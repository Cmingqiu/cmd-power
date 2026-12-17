## Why

状态栏的 CPU / 内存目前取的是运行 cmdpower 的本机整机值。用户切到 SSH 终端时，这两项仍显示本机数据，却和描述远程链路的 Network 并排出现，容易被误读为所连服务器的状态。新需求：**CPU / 内存跟随当前活动会话所在的主机**——已连接 SSH 时取目标服务器的整机值，本地/无会话时取本机。

## What Changes

- CPU 与内存取「**当前主机整机指标**」：活动页签是已连接的 SSH 会话 → 该会话所连目标服务器（不是跳板机）的整机值；本地会话/无会话 → 本机整机值。Network 口径不变（只对活动 SSH 会话做 `echo` 往返计时，本地为 `—`）。
- 远端首版只支持 Linux：复用活动会话已有 SSH 连接与 exec 通道，每 2 秒一次轻量 exec 读 `/proc/stat` 与 `/proc/meminfo`，主进程用相邻快照差分出整机 CPU%，内存已用取 `MemTotal − MemAvailable`；不在远端 `sleep`，不轮询非活动会话，不新开连接。超时（约 1.5 秒）本轮作废、下轮重试，不堆叠。
- 切换来源立即清空上一来源的 CPU / 内存并显示 `—`，不混显；SSH 连接中/已断开/失败时也显示 `—`，不回退本机值；切回本地立即恢复本机值；同一主机的多个已连接 SSH 页签之间切换不清空，只有主机变了才重新取样。远端单项取不到 → 该项 `—`、其余照常、自动重试。
- 状态栏标签与布局不变；给 CPU / 内存值加原生悬停提示（`title`）标明归属，如「来自 192.168.1.5 的整机指标」「来自本机的整机指标」；Network 不加。
- 阈值、颜色、显示格式不变。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `system-metrics`: 采集口径从「本机整机指标」改为「当前主机整机指标」；新增远端 Linux 采样、来源切换与失败降级、同主机连续性与来源隔离、CPU/内存的归属悬停提示。

## Impact

- **共享契约**：`src/shared/metrics.ts` 新增 `MetricSource` / `MetricsTarget`，`SystemMetrics` 携带 `source`；`src/shared/ipc.ts` 重新导出并更新 `MetricsTarget`。
- **主进程**：`src/main/metrics/index.ts` 增远端 `/proc` 解析、远端采样状态与按来源切换；`src/main/ipc.ts` 的 `metrics:setTarget` 接受新的目标结构并传给采样器。
- **渲染层**：`src/renderer/src/App.tsx` 按活动页签的主机与连接状态上报目标，并把期望来源与显示标签传给状态栏；`src/renderer/src/shell/StatusBar.tsx` 忽略非当前来源的更新、按连接状态显示 `—`、为 CPU/内存加归属 `title`。
- **测试与文档**：`tests/unit/metrics.test.ts`、`tests/e2e/metrics.spec.ts`；`openspec/specs/system-metrics/spec.md`、`README.md`、`GLOSSARY.md`。
- **不变**：不新增依赖、设置项、IPC 通道或连接；不改变阈值、颜色、数值格式与三项布局；不改变 Network 的 `echo` 往返口径。

## Non-goals

- 不支持非 Linux 远端（Windows OpenSSH、macOS/BSD）的 CPU/内存采样；这些远端显示 `—` 并继续重试，不回退本机值。
- 不展示远端进程级排行、磁盘、网络吞吐等额外指标；不做多主机同时采样或历史曲线。
