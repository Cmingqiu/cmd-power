# P3 收尾：系统指标状态栏、补全浮层、输入行高亮与水印

| 项 | 值 |
|---|---|
| 日期 | 2026-12-15 |
| 规模 | N |
| 改动文件 | 新增 `src/shared/metrics.ts`、`src/main/metrics/index.ts`、`src/renderer/src/shell/CompletionPopover.tsx`、`src/renderer/src/styles/completion.css`、`src/renderer/src/terminal/TerminalWatermark.tsx`、`tests/unit/metrics.test.ts`、`tests/e2e/metrics.spec.ts`；修改 `src/shared/ipc.ts`、`src/preload/index.ts`、`src/main/ipc.ts`、`src/renderer/src/api.ts`、`src/renderer/src/App.tsx`、`src/renderer/src/shell/StatusBar.tsx`、`src/renderer/src/styles/statusbar.css`、`src/renderer/src/hints/{candidates,controller,decide-key}.ts`、`src/renderer/src/terminal/{TerminalView.tsx,xterm.ts}`、`src/renderer/src/styles/{terminal,statusbar,files}.css`、`src/renderer/src/styles.css`、`src/renderer/src/SettingsDialog.tsx`、`src/renderer/src/main.tsx`、`tests/unit/hints-{candidates,controller,decide-key}.test.ts`、`tests/e2e/{hints,shell}.spec.ts`、`README.md`、`openspec/changes/terminal-workbench-ui/tasks.md` |
| 验证 | 已通过 `pnpm typecheck`、`pnpm lint`、`pnpm test`（42 files / 502 tests）、`pnpm test:e2e`（`electron-vite build` + Playwright：46 passed / 4 skipped，2.7m）；1920×1200 截图与 `docs/design/terminal-workbench-16x10@2x.png` 并排比对。未覆盖：`real-target.spec.ts` 3 例（需真实 Linux 目标）、`packaged.spec.ts` 安装包静默安装 1 例 |

## 改了什么

P3 把底部状态栏从占位填成网络 / CPU / 内存三项真实指标，把多候选补全从「只计数」升级为可浏览、可键盘/鼠标接受的浮层，并给终端补上当前输入行高亮、右下角品牌水印与水印开关；同时完成 Tab 顺序 / 焦点可见性 / reduced-motion 收尾。`openspec/changes/terminal-workbench-ui/tasks.md` 的 3.1–3.10 全部勾选。

- **状态栏**：主进程每 2s 采整机 CPU/内存、每 5s 对活动 SSH 会话做一次 `echo` 往返计时；渲染层只订阅并显示三项（`StatusBar.tsx:65`），缺值显示中性 `—`，本地/无会话网络项恒为 `—`。
- **补全浮层**：多候选时展开 `CompletionPopover`，↑↓ 移高亮、Tab 接受高亮项、Esc 关闭、Enter 原样回车、鼠标点击接受；唯一候选仍只走虚影；浮层展开时虚影隐藏；候选上限、来源、排序与虚影共用同一套（`hints/controller.ts:110`、`hints/candidates.ts:78`）。
- **终端收尾**：xterm 内当前行整行低对比底色（`xterm.ts:134`），失焦与 alternate buffer 下移除；右下角 200px / 8% 品牌水印（`TerminalWatermark.tsx`），设置里可开关（`SettingsDialog.tsx:217`）；终端样式集中迁入 `styles/terminal.css`；补齐全局 reduced-motion 与若干 focus-visible。

## 影响面

- **IPC / preload**：`shared/ipc.ts` 新增 `IPC.metricsSetTarget` / `IPC.metricsUpdate`、`MetricsTarget`、`MetricsUpdateEvent`，并再导出 `SystemMetrics`；preload 白名单新增 `window.cmdpower.metrics.setTarget/onUpdate`（`preload/index.ts:152`），渲染层包装在 `api.ts:80`。
- **主进程**：`registerIpc` 创建并（非测试环境）启动采样器（`main/ipc.ts:215`、`:221`）；`metrics:setTarget` handler 在 `main/ipc.ts:780`；`dispose` 调 `metrics.stop()`（`:792`）。`main/index.ts` 未改。`SessionManager.exec` 未改，仅被采样器复用。
- **渲染层**：`App.tsx:183` 在活动会话变化时 `setTarget`；`StatusBar.tsx:68` 订阅 `onUpdate`；`TerminalView.tsx:115` 的 `onDisplay` 同时驱动 ghost 与浮层状态，`:303` 点击接受后回焦终端，`:385` 按 `watermarkEnabled` 挂水印，`:386` 挂浮层。
- **提示控制器**：`HintDisplay` 形状与语义未变；`HintKeyState` / `KeyAction` 形状未变；唯一候选（非浮层）的 acceptKey 语义保持不变；`decide-key` 只把接受范围扩展到「列表展开且 acceptKey !== 'off' 时的显式高亮项」。
- **样式**：`styles.css` 里的终端规则迁到 `styles/terminal.css`（`terminal.css:56` 起），`main.tsx:13` 新引入 `completion.css`；新增 `.term-watermark`（`terminal.css:135`）、decoration 锚点层不拦截指针（`terminal.css:127`）、全局 reduced-motion（`terminal.css:156`）、`.files .file-row:focus-visible`（`files.css:200`）。
- **未确认的调用方**：`metrics:update` 仅由主进程采样器 / 测试注入发送，渲染层只在 `StatusBar.tsx` 订阅；`window.cmdpower.metrics` 只被 `api.ts` 包装。检索方式：`grep -R "metricsUpdate\|metrics:update\|\.metrics\." src tests`。

## 实现核心

1. **指标口径与「安静」推送**（`main/metrics/index.ts:116`）。CPU 用两轮 `os.cpus()` 累计时间做整机差分（首轮 `null`），内存用 `totalmem - freemem` 并保留 1 位小数；RTT 探测 `echo`、1500ms 超时、单飞，再叠一层 `Promise.race` 防止注入的 exec 不守约（`:186`）。推送按展示精度比较（CPU 整数、内存 0.1GB），RTT 额外要求「变化 ≥5ms、null↔值或 `levelOf('network')` 级别变化」才推（`:96`），避免 5s 抖动引发无意义重渲染，同时 49→50ms 越界仍即时变色。`metrics:setTarget` 变化时 `setTarget()` 立即清旧 RTT 并只在快照有变化时推送（`:221`），避免切到本地会话后旧网络值残留；它不触发 CPU/内存采样或探测，因此 `CMDPOWER_TEST_METRICS=1` 下不会覆盖 e2e 注入的假事件（`main/ipc.ts:221`）。
2. **候选统一进列表，上限作用在合并后**（`hints/controller.ts:409`）。普通候选（历史/片段/后缀型路径）与重写型路径候选先合并且统一按 `compareCandidates` 排序，`candidateLimit` 由 `cappedEntries()` 在合并全集上截断；`candidates()` 只在提示可见时返回视图，浮层是否展开由 `display.candidateCount > 1` 决定。清空候选时递增 query token（`:359`），异步结果回来只能命中当前输入。
3. **浮层的锚定与边界**（`CompletionPopover.tsx:67`）。用 `buffer.cursorY + baseY - viewportY` 与 xterm 单元格尺寸算输入行顶部；常规贴输入行上方，若上方不足 `MIN_HEIGHT=44px`（如新终端第一行）则翻到输入行下方，仍保证不与输入行带重叠、四边不越出 `.xterm-screen`、候选多时列表内部滚动。输入行滚出视口则不渲染；滚动/缩放/字体/切 tab 由 xterm 事件、`ResizeObserver` 与 `layoutKey` 重算。
4. **键位取舍**（`hints/decide-key.ts:63`、`:67`）。Enter 的既有契约不动（在 accept 判断之前处理，原样回车）；列表展开且 `acceptKey !== 'off'` 时无修饰 Tab 固定接受高亮项，右方向键/Ctrl+Space 配置仍可接受；`acceptKey='off'` 保留「只提示不补全」，Tab 透传但鼠标点击仍可显式接受；Shift+Tab / Ctrl+Tab 不触发。Esc 沿用「抑制当前行」语义。
5. **输入行高亮的实色换算与生命周期**（`xterm.ts:44`、`:134`）。xterm 6 的 decoration 只接受 `#RRGGBB`，用预乘实色：深色 `#12161b`（≈ `rgba(255,255,255,.028)` over `#0b0f14`）、浅色 `#f0f1f3`；只保留一个 marker+decoration，按「光标绝对行 : 列数 : 主题」复用，失焦/alternate/关闭时移除，marker 或 decoration 被裁剪/重置回收时用 `queueMicrotask` 重锚。高频事件经 rAF 合并。
6. **A11y 与动效**。全局 reduced-motion 兜底（`terminal.css:156`），主机列表/输入控件/文件行/终端工具条的 focus-visible 内缩或加粗，终端 decoration 锚点层 `pointer-events: none`，水印 `aria-hidden`。已核 DOM 顺序（rail → ctxbar → 终端 → 分隔条 → 文件 → 状态栏）无焦点陷阱；弹窗焦点管理、TreeView 键盘导航等范围外缺口未在本轮处理（见风险）。

## 架构

```mermaid
flowchart LR
  subgraph main[主进程]
    MM["main/metrics/index.ts<br/>createMetrics（新增）"]
    MIC["main/ipc.ts<br/>metrics:setTarget / metrics:update（修改）"]
  end
  subgraph shared[共享契约]
    SM["shared/metrics.ts<br/>levelOf/formatMetric/memoryPercent（新增）"]
    SI["shared/ipc.ts<br/>metrics 通道与载荷类型（修改）"]
  end
  subgraph renderer[渲染进程]
    API["preload/index.ts + api.ts<br/>metrics.setTarget / onUpdate（修改）"]
    APP["App.tsx<br/>setTarget 跟随会话（修改）"]
    SB["shell/StatusBar.tsx<br/>三项指标渲染（修改）"]
    HINTS["hints/controller.ts + decide-key.ts<br/>候选视图/键位（修改）"]
    CP["shell/CompletionPopover.tsx<br/>候选浮层（新增）"]
    TV["terminal/TerminalView.tsx<br/>浮层/水印接线（修改）"]
    XT["terminal/xterm.ts<br/>输入行高亮（修改）"]
    WM["terminal/TerminalWatermark.tsx<br/>水印（新增）"]
  end
  MM --> MIC
  MIC --> API
  SI --> API
  SM --> MM
  SM --> SB
  API --> APP
  API --> SB
  HINTS --> CP
  CP --> TV
  WM --> TV
  XT --> TV
```

## 流程：补全浮层

```mermaid
flowchart LR
  IN["TerminalView onData（未改）"] --> C["HintsController.input"]
  C --> S["HintsController.settle<br/>合并/排序/上限"]
  S --> V["candidates() + selectedIndex"]
  V --> P["CompletionPopover"]
  C --> D["HintDisplay → onDisplay"]
  D --> G["ghost-overlay（未改）"]
  D --> P
  K["xterm custom key handler（未改）"] --> KD["HintsController.keydown"]
  KD --> DK["decideKeyAction<br/>Enter/Tab/↑↓ 决策"]
  KD --> A["acceptEntry / acceptCandidate"]
  A --> SEND["sendInput（未改）"]
  P -->|onPick| A
```

## 时序：指标采样与推送

```mermaid
sequenceDiagram
  participant R as Renderer App/StatusBar
  participant I as main/ipc.ts
  participant M as main/metrics createMetrics
  participant S as SessionManager.exec（未改）
  R->>I: metrics:setTarget { sessionId }
  I->>M: setTarget(sessionId)（清旧 RTT、按需推送）
  loop 每 2s
    M->>M: os.cpus 差分 / 内存采样
    M-->>R: metrics:update（展示值变化时）
  end
  loop 每 5s 且目标为 SSH
    M->>S: exec(sessionId, 'echo', 1500ms)
    S-->>M: 往返耗时 / 失败
    M-->>R: metrics:update（RTT 变化≥5ms、级别变化或 null↔值）
  end
```

## 风险与未验证项

- **首行下翻与折行输入**：上方不足 44px 时浮层翻到输入行下方，与 spec「锚定在上方」的字面表述不同（物理上不可满足时的取舍）；输入折成多行时锚点取光标屏幕行，浮层会盖住同一逻辑行上半段（xterm 公共 API 拿不到逻辑行起点，ghost-overlay 同样如此）。
- **本地终端的提示/浮层**：本轮 e2e 的虚影/浮层只覆盖 SSH 夹具。实测本地 PowerShell（PSReadLine 预测文本写入缓冲）与 `cmd.exe` 下用用户片段未出虚影/浮层，疑与本地 ConPTY 回显对齐有关，P3 未修复也未单独覆盖。`real-target.spec.ts`（真实 Linux）与打包安装为 skipped。
- **acceptKey 的边角**：`acceptKey='off'` 时列表里 Tab 仍透传、不自动接受（与「关闭接受」设置一致；鼠标点击仍接受）；配置为右方向键/Ctrl+Space 时 Tab 在列表里仍接受，但底部图例始终写 `Tab 接受`（off 时隐藏该项）。
- **候选上限为 1**：多候选仍按多候选处理（不画虚影、浮层只显示 1 行），`candidateCount` 保持截断前总数。
- **指标推送**：CPU/内存首轮无基线时 CPU 为 `null`，`start()` 的首次 tick 可能早于窗口创建而丢失，状态栏最迟约 2s 后出现数值；RTT 探测命令用 `echo`（design D6 写的是 `:`），阈值推送按展示精度 + RTT 5ms/级别变化，与 design 的「RTT ≥5ms」略有出入（多保留级别变化）。`CMDPOWER_TEST_METRICS=1` 是测试专用开关。
- **渲染细节**：浮层定位读取 xterm 渲染服务的私有单元格尺寸（读不到时回退到屏幕尺寸/行列数）；高亮使用 `registerDecoration` 的 `#RRGGBB` 预乘色，深色 `#12161b` 对比很弱（设计意图），WebGL 下的实际观感未做像素断言；多实例 `BrandMark` 会重复 `brand-mark-*` SVG 渐变 id。
- **未做的 A11y 范围**：弹窗无焦点陷阱/初始聚焦/Esc/焦点归还、TreeView 无方向键树导航且每行都是 Tab 停靠点、FilesPane 无 aria-live、rail 的 tablist 结构不完整、Menu 打开后 Tab 移出不会自动关——均记录待后续任务。
- **环境**：只在 Windows 11 验证；e2e 过程中既有「最大化三键」用例出现过一次环境性 flake，单跑与全量重跑均通过。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm typecheck` | 通过（无输出） |
| `pnpm lint` | 通过（无输出） |
| `pnpm test` | 42 files / 502 tests passed |
| `pnpm test:e2e` | `electron-vite build` 成功；Playwright 50 例：46 passed、4 skipped（3 real-target + 1 packaged 静默安装）、0 failed，2.7m |
| 目标用例（过程中） | `metrics.spec.ts` 5 passed；`hints.spec.ts` 5 passed；`shell.spec.ts` 8 passed；`settings.spec.ts` 1 passed |
| 视觉比对 | 1920×1200 截图 `.scratch/p3-shell-popover.png` 与 `docs/design/terminal-workbench-16x10@2x.png` 并排：栏宽、上下文栏、浮层（上方/首行下方）、状态栏三项、水印、文件面板与 rail 的层级和配色一致；差异仅允许的「底部无输入卡」（输入留在 xterm 内，由输入行高亮承接）、终端内容与路径/分支为夹具数据差异 |
| 截图脚本 | 临时 e2e `tests/e2e/p3-visual.spec.ts`（已删除，未入库）；截图留在 gitignored 的 `.scratch/` |
