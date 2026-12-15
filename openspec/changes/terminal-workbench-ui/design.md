## Context

**现状**

- Electron 45 + React 19 + xterm 6 + electron-vite；`src/main` 主进程独占 SSH 连接、PTY、SFTP、设置与历史持久化，`src/preload` 只做白名单桥，`src/renderer` 是纯渲染层（`contextIsolation` + `sandbox`）。
- 渲染层目前由一个 761 行的 `App.tsx` 同时承担外壳与会话生命周期；`SessionSidebar.tsx` 是扁平列表；`FilePanel.tsx` 只服务 SSH（SFTP）；`styles.css` 是单文件主题，强调色为蓝色。
- 会话模型在 `src/renderer/src/tabs.ts`：`Tab = { id, kind: 'ssh'|'local', host, title, status, ... }`，`TabsState` 只保存列表与活动 id；标签不持久化。
- 主进程 `SessionManager` 为每个会话保存 `SessionRecord`：SSH = `PooledConnection`（`connection.client` 可 `exec`）+ 可选 SFTP；本地 = 仅 `dispose`。**目前没有对外暴露 exec 能力**。
- 设置经 `SettingsStore`（原子 JSON）持久化；`AppSettings` 已含 `filePanelWidth`、`sidebarCollapsed`、字体与终端主题。
- 补全在 `hints/`：候选生成、回显对齐、按键决策分开；`decide-key.ts` 明确 Enter 不接受候选，多候选时 Tab 交给 shell，并有单测锁定。
- 窗口是 `BrowserWindow` 默认系统边框；打包目标 NSIS。

**本次变更的范围**：proposal 的 6 个能力（`workbench-shell`、`session-rail`、`terminal-context`、`completion-popover`、`file-panel`、`system-metrics`），共 36 条 Requirement（验证后补齐浮层键位/位置/兼容口径时由 35 拆分为 36）；视觉与尺寸以 `docs/design/terminal-workbench-16x10@2x.png` 为准，唯一刻意偏差是不接管终端输入（见 `brainstorm.md`）。

**约束**：保留 `src/main/ssh/*`、`src/main/local/*`、`renderer/terminal/*`、`hints/*` 的逻辑不改行为；不引入 UI 框架；Windows 优先、macOS 可运行；渲染进程不得获得 Node 直通；新增能力必须能在无网/无 git/无 SSH 的环境下降级。

## Goals / Non-Goals

**Goals:**

- 用「hooks 抽取 + 壳组件重组」把外壳换掉，同时让 `src/main/ssh`、`src/main/local`、`renderer/terminal`、`hints` 的行为与测试保持绿。
- 新增四块主进程能力：本地文件系统、git 状态、SSH exec（供 git 与 RTT 复用）、系统指标；全部沿用现有 `IpcResult<T>` 契约与错误规整方式。
- 文件面板抽象出统一数据源，远端/本地共用树与操作；git 标记与上下文栏分支来自同一份 `GitStatusDto`。
- 无边框窗口、自绘三键、拖拽区、双击最大化，且不破坏现有键盘操作与 e2e 流程。
- 补全浮层复用既有候选管线，**不改变** `decide-key.ts` 的 Enter/Tab 既有契约（只把 Tab 的接受范围从「唯一候选」扩展到「显式高亮项」）。
- 分三阶段落地，每阶段可独立运行、可回滚。

**Non-Goals:**

- 不接管终端输入（无行编辑器、无独立输入卡），不改 readline / 密码提示 / 全屏程序。
- 不做会话持久化与恢复、多窗口、分屏、标签拖拽重排。
- 不做分组管理 UI（新建空分组 / 改名 / 删除）、全局搜索、命令面板。
- 不做主题切换（`theme` 字段保留，只交付深色）、不做 macOS 原生交通灯。
- 不改 SSH 认证、连接池、known_hosts、传输协议。

## Decisions

### D1. 外壳用「hooks 抽取 + 壳组件重组」，不重写

把 `App.tsx` 里与会话生命周期相关的状态与副作用原样搬进 `session/useSessionRuntime.ts`（启动建标签、`attempt`、凭据、端口接线、OSC7、关闭/重连、焦点恢复），`App.tsx` 只保留组装、弹窗挂载与全局快捷键；外壳换成 `AppShell + Rail + ContextBar + StatusBar + FilesPane`。

- 为什么：这些 effect 串着 MessagePort 转交、resize、StrictMode 双执行等易错细节，重写等于重开风险；壳组件是纯展示，拆分成本低。
- 备选：重写 renderer（回归面最大，收益仅代码整洁）；引入 UI 框架（与纯 CSS/手写控件冲突，多一套令牌体系）。均不采用。
- 验收：抽取完成时现有 vitest 全绿，e2e 仅因 DOM 选择器变化而失败，不因行为变化失败。

### D2. 状态归属：标签状态留在渲染层，持久化只走设置

- `Tab` 增加 `group: string`；`tabs.ts` 现有纯函数保持不变，新增 `setGroup(state, id, group)`、`groupsOf(state)`（按首次出现顺序聚合）、`moveToGroup`。
- 分组折叠、最近分组、两侧栏折叠、栏宽全部进 `AppSettings`（`collapsedGroups`、`recentGroups`、`sidebarCollapsed`、`filesCollapsed`、`filePanelWidth`、`railWidth`）。
- 不引入 Redux/Zustand：状态由 `AppShell` 一层持有，纸面依赖不超过两层 props。

### D3. 文件面板：统一数据源 + 共享树视图

```ts
type TreeEntry = { name: string; path: string; type: 'dir' | 'file' | 'other'; isHidden: boolean; git?: GitMark }
type FileSource = {
  kind: 'remote' | 'local'
  root: string
  list(path: string): Promise<TreeEntry[]>            // 懒加载单层
  mkdir(path: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  remove(path: string, kind: 'dir' | 'file'): Promise<void>
  supportsTransfer: boolean                            // remote=true, local=false
}
```

- remote adapter 直接复用现有 SFTP 调用（`fs:listDir` 等），本地 adapter 走新增 `localfs:*`；两者把结果映射成 `TreeEntry`，`git` 字段由 `GitStatusDto.changes` 按 `path` 注入。
- `TreeView` 只管渲染与交互（虚拟滚动、展开态、选中、右键菜单），不认识数据来源；`FilesPane` 根据活动会话构造 `FileSource`。
- 上传/下载只在 `supportsTransfer` 时出现在右键菜单与底部状态条；`搜索` 由 adapter 实现（远端新写递归 `readdir` 遍历，本地用 `fs` 递归），深度/条数上限 500，支持 `AbortSignal`。
- 为什么：现有 `FilePanel` 的虚拟滚动、跟随、传输态都是资产，抽数据源比复制一份本地面板便宜，也避免两套树行为漂移。

### D4. 本地文件系统通道

```
localfs:listDir   { path }            -> LocalEntryDto[]
localfs:mkdir     { path }            -> null
localfs:rename    { from, to }        -> null
localfs:remove    { path, kind }      -> null
localfs:homeDir   {}                  -> { path }
```

- 校验：绝对路径、存在性、类型匹配（`kind` 与实际不符即拒绝）、非法字符（`\0`）；错误统一映射成 `E_LOCALFS_*` 的 `IpcResult`。
- **不做 root jail**：终端本身已有同等本地权限，面板 jail 不提升安全边界；渲染进程仍是受信内容（CSP 收口、无远程内容），只做参数校验。
- 备选：把操作限制在打开时的根目录内（用户体验变差且需要额外"换根"交互），或复用 SFTP 虚拟机（增加一层无意义抽象）。均不采用。

### D5. git 状态：本地 `execFile` + 远端 `SessionManager.exec`

- `SessionManager` 新增 `exec(sessionId, command, timeoutMs): Promise<{ code: number | null; stdout: string }>`：SSH 会话取 `SessionRecord.lease.connection.client.exec`，本地会话或无会话抛 `E_NO_EXEC`；超时 kill 通道。这是唯一新增的远端执行入口，**只允许内部模块调用**，不暴露给渲染进程。
- 本地：`execFile('git', ['-C', path, 'rev-parse', '--abbrev-ref', 'HEAD'])` 与 `['-C', path, 'status', '--porcelain=v1', '-z']`；远端：`sessions.exec(id, 'git -C <引号转义> ...')`。
- 解析：`porcelain -z` 输出按 `\0` 切分，取两字符状态码 → `M/A/D/U/R`；路径统一成正斜杠并与面板 `TreeEntry.path` 对齐。
- 缓存与节流：按「来源 + root 路径」缓存 5s；cwd 变化与面板刷新触发 500ms 防抖重取；任何失败（非零退出、超时、非仓库）返回 `{ branch: null, changes: null }`，渲染层整块隐藏。
- 为什么用 exec 而不是读 `.git` 文件：远端 `.git` 可能不在本机、可能被 worktree/packed-refs 复杂化，`git` 命令是唯一可靠口径；RTT 复用同一条 exec 通道，避免为指标再开连接。

### D6. 系统指标：主进程采样 + 渲染层只做展示

- `main/metrics`：2s 采样 `os.cpus()` 差分（整机 CPU，首轮无基线为 `null`）与 `1 - freemem/totalmem`（整机内存，GB 保留 1 位小数）；5s 对「活动 SSH 会话」执行 `sessions.exec(sessionId, 'echo', 1500)` 计时得 RTT，本地会话/无会话为 `null`。**实现修正（验证后对齐）**：探测命令用 `echo` 而非 `:`（Windows 远端同样可用、stdout 忽略），1500ms 超时并叠加 `Promise.race`，同一时刻只跑一次探测。
- 活动会话由渲染层推送：`metrics:setTarget { sessionId: string | null }`，tab 切换时更新；主进程不猜测活动会话。**实现修正（验证后对齐）**：handler 调采样器的 `setTarget()`，目标变化时立即清空旧 RTT、重置探测节拍并按变化推送（不触发 CPU/内存采样或探测），避免切到本地后旧网络值残留；`CMDPOWER_TEST_METRICS=1` 时不启动定时器（仍注册 handler）供 e2e 注入假指标。
- 采样器注入 `{ now, cpuSnapshot, memorySnapshot, exec, send, getTarget }` 依赖，单测用假时钟与假 exec；**实现修正（验证后对齐）**：CPU/内存值先量化到展示精度（整数 % / 0.1GB），变化即推；RTT 在 null↔值、|Δ|≥5ms 或 `levelOf('network')` 级别变化时推（49→50ms 边界即使 <5ms 也推，避免颜色滞后）；上次快照初始为全 null，全 null 不推送。
- 阈值与格式化是纯函数放 `shared/metrics.ts`，主进程与渲染层共用，防止两边阈值漂移（`49/50/150`、`69/70/90`、`74/75/90` 边界写进单测）。
- 为什么不在渲染层采集：渲染层拿不到整机 `os`，也不该在 UI 线程做定时器；主进程采样一次、多个窗口复用。

### D7. 无边框窗口与自绘三键

- `BrowserWindow`：`frame: false`（win32/linux）、`titleBarStyle: 'hidden'`（darwin）、`backgroundColor: '#0b0f14'`、`minWidth: 960`、`minHeight: 640`。
- 新增 `main/window.ts` 注册 `window:minimize` / `window:toggleMaximize` / `window:close` / `window:isMaximized`，并在 `maximize`/`unmaximize`/`restore` 事件上 `webContents.send('window:maximized', boolean)`。
- 拖拽：`.rail__head`、`.ctxbar` 设 `-webkit-app-region: drag`，内部按钮/输入设 `no-drag`。**实现修正（Task 7）**：Electron 的 drag 区会吞掉指针事件（官方文档：draggable regions ignore all pointer events），因此真实鼠标双击最大化由系统 caption 行为完成，两个拖拽区在渲染层另挂同一兜底 handler（事件若被投递时切换一次）；Windows 为主要验收平台，Linux 无 caption 场景下的双击最大化需人工确认。
- 为什么不叠 `titleBarOverlay`：右上角是文件面板，系统按钮会压住面板头部操作；自绘三键放上下文栏最右是唯一不冲突的位置。

### D8. 补全浮层：复用候选管线，只新增视图与局部键位

**实现修正（验证后对齐）**：浮层不监听键盘、不接管焦点；键位走 `TerminalView` 既有的 `attachCustomKeyEventHandler` → `HintsController.keydown` → `decide-key` 在 xterm 编码前判定。初稿写的「React 组件监听 keydown」与实现不符，以本节为准。

- **候选视图**：`hints/controller` 暴露 `candidates(): CandidateView[]`（`{ text, source, ranges }`，`source` 为 `'history' | 'path' | 'snippet'`）、`selectedIndex` 与 `acceptCandidate(index)`；`HintDisplay` 保持不变（多候选 `ghostText=null`、`candidateCount` 为截断前总数）。普通候选与带引号的「重写型」路径候选先合并，再用同一 `compareCandidates` 排序；`candidateLimit` 作用于合并后的全集，而不是只截断普通候选。
- **命中区间**：`matchRanges(input, text)`（`hints/candidates.ts`）高亮输入最后一个 token 在候选文本中的一次出现：优先从该 token 在输入里的起点向后找，避免点亮候选前缀里碰巧同名的字符（`echo o` 只亮 `one` 里的 `o`）；输入以空白结尾时高亮补全后缀；重写型候选按 token 在重写文本中的位置定位；找不到时整条兜底。区间必须非空且落在文本内（单测锁定）——当前候选匹配仍是前缀匹配，没有模糊匹配。
- **展开条件与虚影互斥**：`candidates()` 在提示可见时返回上限内的视图（含唯一候选的那一项），浮层是否展开由 `display.candidateCount > 1` 决定。`TerminalView` 的 `onDisplay` 以该条件调用 `overlay.setText(open ? null : display.ghostText)`：多候选展开时虚影隐藏，关闭/唯一候选时按 `display.ghostText` 恢复；没有候选不渲染浮层。Esc 走既有 `suppress()` 抑制当前行（不发字节、输入不变，继续输入/换行后重新计算）。
- **键位**：↑ / ↓ 循环移动高亮并消费按键（不漏 `\x1b[A/B`）；Esc 关闭并抑制当前行；Enter 由 controller 拦截后显式发送 `\r` 并关闭（等价于透传，绝不接受候选）；`Tab` / 配置的接受键接受高亮项，`acceptEntry` 走现有整行重写/重发插入文本路径（不发送 `\t`）；其余键透传 xterm。`Shift+Tab` / `Ctrl+Tab` 等带修饰的 Tab 不触发接受（配置的接受键按其既有修饰键规则匹配）。
- **接受键口径**：浮层展开且 `acceptKey !== 'off'` 时，Tab（无修饰键）MUST 接受高亮项，同时 `right-arrow` / `ctrl-space` 配置的接受键也仍可接受；`acceptKey='off'`（只提示不补全）时 Tab 与接受键透传终端、不自动接受，浮层只读（↑↓ / Esc / Enter 仍有效），鼠标点击仍可显式接受。唯一候选（非浮层）完全沿用既有 acceptKey 语义。底部图例在非 off 时显示 `Tab 接受`，off 时隐藏该项（不按配置键改文案）。
- **鼠标与焦点**：候选行 `mousedown` 阻止默认行为（不把焦点从 xterm 隐藏 textarea 抢走），`click` 调 `acceptCandidate(index)`（与 Tab 同一接受路径），接受后 `term.focus()` 回焦终端。
- **锚定与首行回退**：锚点取 `buffer.cursorY + baseY - viewportY` 与 xterm 单元格尺寸（`CompletionPopover` 内测量，参考 `ghost-overlay`；读不到渲染服务单元格时回退到屏幕尺寸/行列数），常规贴在输入行上方 `6px`；上方剩余空间不足以容纳最小浮层高度（`MIN_HEIGHT=44px`，如输入行在终端首行）时 SHALL 翻到输入行下方，仍不遮挡输入行。左右各留 `8px`、宽度上限 `486px`、高度受 `.xterm-screen` 上下边界约束；候选多时列表 `overflow-y:auto` 内部滚动，高亮项自动滚进视口；`term.onRender/onScroll/onCursorMove/onResize`、`ResizeObserver` 与字体设置变化（`layoutKey`）触发重算；输入行滚出视口时不渲染。
- **回显对齐与降级**：浮层与虚影共用回显对齐模型——回显被关闭/不符，或 shell 在输入行内插入预测/重写文本（如本地 PowerShell 的 PSReadLine）时，静默降级为不提示。终端自动发出的焦点报告（`\x1b[I` / `\x1b[O`）不得改变回显对齐（在喂给回显模型前忽略，字节仍照常经 `sendInput` 发往远端），否则聚焦即进入 unknown、首行永远不出提示。
- 为什么不让 Enter 接受：`decide-key.ts` 的约定是刻意的（避免破坏 shell 的补全/确认语义），改动会牵连密码提示与全屏程序；Tab 接受从「唯一候选」扩到「显式高亮」是严格扩展（`acceptKey='off'` 除外），不改变默认路径。

### D9. 当前输入行高亮

- 在 `terminal/xterm.ts` 增加 `setActiveLineHighlight(enabled)`（默认开启）。**实现修正（验证后对齐）**：xterm 6 的 `IDecorationOptions` 只接受 `#RRGGBB`，整行尺寸用 `width`/`height` 而非 `rows`——用 `registerMarker(0)` 锚当前光标行、`registerDecoration({ x: 0, width: term.cols, height: 1, layer: 'bottom', backgroundColor })`；实色按设计叠层预乘：深色 `#12161b`（约 `rgba(255,255,255,.028)` over `#0b0f14`）、浅色 `#f0f1f3`。只保留一个 marker+decoration，按「光标绝对行 : 列数 : 主题」复用；焦点跟随 xterm textarea 的 focus/blur（window blur/focus 兜底）；`onCursorMove`/`onLineFeed`/`onWriteParsed` 经 rAF 合并，`onResize` / `buffer.onBufferChange` 立即刷新；失焦、alternate buffer、关闭时移除；marker/decoration 被回收时重锚。
- 高亮不拦截输入、不改变光标与选择语义；`layer:'bottom'` 让选区绘制在其上，decoration 锚点层 `pointer-events: none`；`theme` 变化时按新实色重建。
- 备选：用 DOM 覆盖层画高亮（与 xterm 的行高/缩放同步易漂移）；用选区实现（会干扰用户选择）。均不采用。

### D10. 样式、字体与资源

- 拆分 `src/renderer/src/styles/`：`tokens.css`（色彩/间距/圆角/字体变量）、`base.css`（reset、focus-visible、滚动条）、`shell.css`、`rail.css`、`ctxbar.css`、`files.css`、`statusbar.css`、`terminal.css`、`completion.css`、`dialogs.css`，由 `main.tsx` 顺序导入。**实现修正（验证后对齐）**：本次未删除旧的单文件 `styles.css`——它仍被 `main.tsx` 首位导入，承载全局控件/弹窗/主机列表/文件树基础等遗留规则（与 `styles/*.css` 有重叠）；完整迁移并删除它是后续清理项，不影响本变更能力与验收。
- 字体：`src/renderer/src/assets/fonts/{inter-latin.woff2, jetbrains-mono-latin.woff2}`（OFL，latin 子集，约 90KB），`tokens.css` 里 `@font-face` + `font-display: swap`；`Settings.fontFamily` 默认值改为 `JetBrains Mono, Cascadia Mono, Consolas, monospace`，用户自定义值仍优先。
- 品牌：`BrandLockup.tsx` / `BrandMark.tsx` 内联用户 SVG（id 加前缀避免与其它 SVG 冲突），不重新着色；水印由 `settings.watermarkEnabled` 控制，默认开启、透明度 8%。
- 不引入任何 CSS-in-JS / 原子类框架。
- **实现修正（验证后对齐）**：终端主题抽到 `terminal/theme.ts`（`TERMINAL_THEMES` / `themeFor` / `ACTIVE_LINE_BG`）。深色主题 red/green/yellow 与 `--err/--ok/--warn` 同值，其余 ANSI 取低饱和色、bright* 稍亮；光标从蓝色改为青绿（深色 `#3fbf9a`、浅色 `#23866f`）；浅色主题的语义三色取同色相更深变体（`#c0524a/#1f8a63/#946616`，对 `#f7f8fa` 对比 ≥4:1）。应用提示使用语义色并带小符号（`✗` 连接失败、`⚠` 退出/关闭）。命令/参数/路径等语法着色由远端 shell 输出并经由该 ANSI 色板呈现，应用不接管输入行着色。

### D11. 测试与 e2e 迁移

- 组件加 `data-testid`（`rail`、`group:<name>`、`tab:<title>`、`ctxbar`、`statusbar`、`files-pane` 等），e2e 从类名选择器迁移到 testid，先补 testid 再改 DOM，降低一次性失败面。
- 迁移顺序：`session-sidebar.spec.ts` → rail；`tabs.spec.ts`（标签栏断言删除，改侧栏断言）；`panel-*.spec.ts`（六按钮 → 五操作）；`settings.spec.ts`（入口改为 rail 底部）；`security.spec.ts` 断言 preload 白名单新增通道。
- 新增 e2e：分组聚合与折叠、改分组、本地文件面板（新建/删除/全部折叠/无上传下载）、git 标记（用临时 git 仓库）、状态栏（本地会话 Network 为 `—`、阈值着色）、品牌与无顶栏断言、窗口三键存在。

**接口契约（新增 IPC，沿用 `IpcResult<T>`）**

| 通道 | 入参 | 返回 |
|------|------|------|
| `localfs:listDir` | `{ path }` | `LocalEntryDto[]` |
| `localfs:mkdir` / `localfs:rename` / `localfs:remove` | `{ path }` / `{ from, to }` / `{ path, kind }` | `null` |
| `localfs:homeDir` | — | `{ path }` |
| `git:status` | `{ source: 'local' \| 'remote'; path: string; sessionId?: string }` | `GitStatusDto` |
| `metrics:setTarget` | `{ sessionId: string \| null }` | `null` |
| `window:minimize` / `window:toggleMaximize` / `window:close` / `window:isMaximized` | — | `null` / `boolean` |
| `metrics:update`（main→renderer 事件） | — | `SystemMetrics` |
| `window:maximized`（main→renderer 事件） | — | `boolean` |

**设置增量**：`filesCollapsed: boolean`、`collapsedGroups: Record<string, boolean>`、`recentGroups: string[]`（上限 8）、`watermarkEnabled: boolean`、`railWidth: number`；`sidebarCollapsed` 语义改为「窄条」。缺字段用 `DEFAULT_APP_SETTINGS` 补齐，老版本读到未知字段忽略。

## Risks / Trade-offs

- [抽 hooks 时把会话生命周期改坏（端口、焦点、resize）] → 抽取分两步：先原样移动（不改一行逻辑）+ 全量单测/e2e 绿，再换 UI；每步独立提交，可 revert。
- [e2e 选择器迁移造成大批失败、掩盖真回归] → 先加 `data-testid`（不改行为）单独提交，再改 DOM；失败按 spec 逐个修，不整体重录。
- [远端 git / RTT 的 exec 与 `initCommand` 写同一 shell 通道冲突] → exec 走独立的 `client.exec` 通道，不与交互式 shell 混用；超时 kill。
- [无边框窗口在 Windows 下的贴边吸附、DPI 缩放、最大化图标状态不同步] → 只用 IPC 控制窗口并使用主进程事件驱动图标；验收覆盖 125%/150% 缩放与多显示器，macOS 做冒烟。
- [本地 cwd 拿不到导致上下文栏路径长期是初始目录] → 明确降级链并在文档标注限制，不为此改远端 shell 配置。
- [指标采样与 git 轮询增加主进程负载] → 2s/5s 固定节流 + 变化阈值推送 + 单飞（同一时刻只跑一个 RTT 探测）。
- [本地文件面板没有 jail，误删风险] → 与终端权限等价，操作前用现有确认弹窗；不做额外沙箱，避免给出虚假安全感。
- [一次改 36 条 Requirement 跨阶段推进，中期不可用] → P1/P2/P3 每阶段结束都能运行完整功能（P1 只是文件面板仍为远端形态）。

## Migration Plan

- **P1 外壳**：tokens + AppShell/Rail/ContextBar/StatusBar/品牌 + 无边框窗口与三键 + 设置/主机入口迁到 rail 底部；文件面板保持远端 SFTP 形态。验收：外壳视觉对齐稿子（除底部输入卡）、现有 e2e（改选择器后）全绿。
- **P2 文件面板**：`FileSource` 抽象 + `localfs` + `git` + 树视图 git 标记 + 搜索/全部折叠 + 右键菜单 + 底部状态条 + 折叠/宽度。验收：本地/远端两种会话各自可用，git 标记与非仓库降级正确。
- **P3 收尾**：`system-metrics` + `completion-popover` + 当前输入行高亮 + 水印 + 微动画与键盘可达性。验收：状态栏阈值与降级、浮层键位、Tab 走查。
- **回滚**：每阶段独立 commit；设置新增字段向后兼容，回滚到旧版本只会忽略未知字段。无数据迁移。
- **发布**：`pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e` 全绿后打包；首个包含本变更的版本在 Windows 上按 125%/150% 缩放做一次手工走查。

## Open Questions

无。所有跨模块决策已在上文固化；下面两项是验收动作而非未决设计：

1. Windows 贴边吸附（Aero Snap）在无边框下的实际表现需在真实机器上确认；若不可用，在 P1 验收记录中标注，不影响其它能力。
2. macOS 只做冒烟（`titleBarStyle: 'hidden'` + 自绘三键），不在本次交付范围内做深度适配。
