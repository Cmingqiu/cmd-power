# 设计：状态栏跟随当前主机

## 口径（已与用户确认）

| 项 | 口径 |
|---|---|
| Network | 不变：只对当前活动 SSH 会话在既有连接上做 `echo` 往返计时；本地/无会话 `—` |
| CPU | 当前主机整机使用率，2 秒采样窗口、整数 % |
| Memory | 当前主机的整机「已用 / 总量」GB，1 位小数；已用 = 总量 − 可用（Linux `MemTotal − MemAvailable`） |
| 当前主机 | 活动页签是已连接 SSH → 该会话连接的目标服务器；本地/无会话 → 本机 |
| 阈值 / 颜色 / 格式 | 不变 |

## D1 数据归属

- `MetricSource = { kind: 'local' } | { kind: 'ssh'; hostId: string }`；`hostId` 用主机清单里的 `HostSummary.id`（SSH 与 SSH 配置导入的稳定标识）。同一主机的多个页签共享同一来源，切换时不清空。
- `MetricsTarget = { kind: 'local' } | { kind: 'ssh'; hostId: string; sessionId: string | null }`：渲染层按**活动页签**上报，而不是只在「已连接 SSH」时上报。SSH 页签连接中/断开/失败时 `sessionId = null`，主进程据此清空 CPU/内存/RTT 并停止远端采样。本地/无会话上报 `{ kind: 'local' }`。
- `SystemMetrics` 增加 `source: MetricSource`，`MetricsUpdateEvent` 仍是它。渲染层只接受 `source` 与当前活动页签期望来源一致的更新，避免切换瞬间主进程旧来源的在途推送落到新页签；`live`（SSH 已连接）为 false 时三项一律显示 `—`。
- `MetricTarget` 的旧形状 `{ sessionId: string | null }` 直接替换（渲染层与主进程同版本发布，无兼容负担）；`metrics:setTarget` 用 z 的判别联合校验。

## D2 远端采样（Linux）

- 命令：`cat /proc/stat /proc/meminfo`（一条、无远端 sleep；不依赖 grep/head 等外部工具）。走 `SessionManager.exec`，复用会话已有连接；`withTimeout` 1.5 秒（同 RTT 的超时参数），单飞由 `tickInFlight` 保证，不足 2 秒不会叠加第二轮。
- `/proc/stat`：解析首行 `cpu` 的 10 个累计值，映射为现有 `CpuTimes`（user、nice、sys、idle、irq）：`iowait` 归入 idle，`softirq` / `steal` 归入非空闲，`guest` / `guest_nice` 已计入 user/nice 不重复加。主进程保留上一份快照，用 `cpuPercent(prev, next)` 计算整机使用率；首次快照只建基线 → CPU `null`（显示 `—`），下一轮出值。
- `/proc/meminfo`：解析 `MemTotal` 与 `MemAvailable`（kB × 1024 → 字节），复用 `readMemory` 的 GiB 换算与 1 位小数舍入。缺 `MemAvailable` 或字段非法 → 内存两项 `null`（显示 `—`），不影响 CPU。
- 单项缺失只让该项 `null`；整条 exec 失败/超时/输出不可解析 → CPU 与内存都是 `null`。本轮失败不更新成功快照（下一次成功按上一次成功求平均）；不向错误输出猜值。`stdout` 解析与退出码无关（例如 `/proc/meminfo` 缺失时 `cat` 非零退出但仍可解析 `/proc/stat` 的 CPU）。
- 只对「当前活动、已连接」的 SSH 会话采样；本地采样（`os.cpus()` / `totalmem-freemem`）**继续在每轮后台运行**，这样切回本地可立即显示（Q4 的「立即恢复」）。后台本地采样不展示、不推送。
- CPU/内存仍按显示精度（整数 %、0.1GB）比较后才推送；`source` 变化本身也触发推送。

## D3 采样器状态机

- 目标比较：按 `kind + hostId + sessionId`。来源 = `kind + hostId`。
- 来源变化（本地 ↔ SSH，或换主机）：清空当前展示的 CPU/内存/RTT、远端基线，重置探测节拍；本地目标立即用已有本机读数（可能需要下一次 tick 才有 CPU），SSH 目标为 `null`。
- 同一 SSH 主机、已连接 → 已连接（换页签 sessionId）：**保留 CPU/内存读数与 `/proc/stat` 基线**，RTT 按旧行为清空并在下一轮重探（Network 语义不变）。
- 同一主机，connected → 未连接（sessionId 变 null）：清空 CPU/内存/RTT 与基线、停止远端采样；reconnect 后重新建基线。
- `setTarget` 不触发采样/探测（保持原来的「只切换状态并推送」性质）；下一次 tick 才取远端。
- `tick()` 顺序：`syncTarget()`（处理未显式 setTarget 的目标变化）→ 本地快照 → 若目标为已连接 SSH：`await` 远端 exec 并更新（await 后再次校验当前来源/连接状态，过期的结果丢弃）→ `emitIfChanged()` → RTT `probeIfDue` → `emitIfChanged()`。`tickInFlight` 防重入。
- 原有 RTT 逻辑（`echo`、1500ms、5s 节拍、5ms 推送迟滞、单飞）只在目标为已连接 SSH 时运行，其余不变。

## D4 渲染层

- `App`：从活动页签算 `MetricsTarget`（`activeKind/activeStatus/activeSessionId/hostId`）并 effect 上报；把 `{ source, hostLabel, live }` 传给 `StatusBar`。`hostLabel`：SSH 用 `active.host.host`（地址），本地为空；`live = activeKind !== 'ssh' || activeStatus === 'connected'`。
- `StatusBar`：保存最近一次 `metrics:update`；只有 `source` 匹配且 `live` 时参与展示，否则按 `EMPTY_METRICS` 的缺值渲染（中性 `—`）。CPU/内存 `<b>` 的 `title` 为 `来自 ${hostLabel} 的整机指标`（本地为 `来自本机的整机指标`）；Network 无 `title`。标签、布局、阈值着色不变。

## D5 验收与测试

- 单测：
  - `/proc/stat` / `/proc/meminfo` 解析（字段映射、缺字段、非法值、iowait/softirq/steal/guest 口径）。
  - 采样器：SSH 远端 exec 读取 `/proc`、首次 CPU null、第二次差分、内存换算；本地目标不 exec 读 `/proc`；SSH 时展示远端不展示本地；同一主机换 session 保留 CPU/内存；换主机/切本地/断连清空并重取样；远端超时/不支持 → `—` 且本地/其他项照常；过期结果丢弃；推送去重包含 source。
  - IPC：新 target schema 接受三种合法形状、拒绝旧形状/非法值；接线传入 sampler。
- e2e（Playwright Electron）：
  - 注入路径：CPU/内存悬停 `title`（SSH 与本地）；来源不匹配的更新被忽略；SSH 未连接时显示 `—`。
  - 真实采样路径：SSH 测试服务器 `exec` 返回固定 `/proc` 文件内容；验证连上后 CPU/内存变为远端数值（非本机值），切回本地恢复本机值并清掉旧值，再切回恢复远端；`echo` RTT 仍正常。

## 风险

- 远端每 2 秒多一条 exec；只在活动已连接 SSH 时发生，单飞、1.5 秒超时，极慢链路上节奏会自动放慢而不是堆积。
- 仅支持 Linux 的 `/proc`；其他系统或受限环境显示 `—`，符合失败降级。
- 显示的 `GB` 仍按 1024³（GiB）计算（沿用现有格式化）。
- 同一 hostId 的多个主机清单条目（手工重复添加同一地址）被视为不同来源，切换会重新取样。
