## Why

cmdpower 的能力已经有了（SSH / 本地终端 / 文件面板 / 输入提示），但外壳还是 MVP 形态：一条全宽顶栏（品牌、连接状态、版本、设置、主机）压在三栏之上，会话栏是扁平列表，窗口是系统默认边框。能力都在，却拼不出一个「工作台」——这是产品要卖的气质差距，也是这次重构唯一的理由。

视觉方案已经定稿并出图（`docs/design/terminal-workbench-16x10@2x.png`、可查看 `terminal-workbench.html`），设计探索与全部裁定记录在 `brainstorm.md`。本次把稿子落地，同时补齐稿子里占了显眼位置、代码里却为零的四块能力：会话分组、上下文栏的路径与 git 分支、文件面板的本地目录源、底部系统指标。

## What Changes

- **一体化外壳**：删除全宽 `.titlebar`；窗口改为无边框，左上角是品牌锁版（取代 macOS 交通灯），右上角内容区改为文件面板；三栏（会话栏 252 / 终端弹性 / 文件面板 292）+ 横贯整窗的 28px 状态栏；自绘最小化/最大化/关闭三键放在上下文栏最右；栏宽可拖、两侧都能折叠成窄条。
- **会话分组**：会话新增 `group` 字段，侧栏按分组聚合，分组显示名称/计数/折叠，可独立收起；选中态用翡翠青底色 + 2px 左侧细线；状态点四态（连接中/已连接/已断开/失败）。会话操作为双击改名、右键「重命名 / 移动到分组 / 关闭」。**BREAKING（界面行为）**：会话栏「收起」从整列隐藏改为折叠成 56px 窄条。
- **上下文栏**：会话名、路径、git 分支、连接状态；与终端同底色、无分割线；**BREAKING（界面行为）**：设置与主机管理入口从顶栏迁到会话栏底部工具行。
- **当前输入行高亮**：不做独立输入卡（不接管 readline），改为 xterm 内当前输入行整行底色 + 候选浮层锚定其上；路径/分支只在上下文栏出现。
- **文件面板**：按会话来源切换数据源——SSH 会话沿用 SFTP 远端目录，本地会话走本机目录（新增主进程本地 fs 能力）；头部五个操作（搜索文件 / 新建文件 / 新建目录 / 刷新 / 全部折叠）；重命名、删除、上传、下载、隐藏文件开关、跟随状态下沉到行右键菜单与面板底部状态条；目录树显示 git 单字符标记（M/A/D/U/R），支持折叠成 40px 窄条与宽度拖拽。
- **系统指标**：状态栏只放网络 RTT / CPU / 内存三项，右对齐，按阈值着色；CPU/内存取整机，RTT 仅对 SSH 会话在现有连接上做 exec 往返（本地会话显示 `—`，不伪造）。
- **补全浮层**：候选从「仅行内虚影」扩展为「虚影 + 浮动列表」，↑↓ 移动高亮、Tab 接受高亮项、Esc 关闭、可鼠标点选；**Enter 语义不变**（永远原样回车）。
- **品牌与字体**：内联用户提供的两枚 SVG（锁版用于左上角、方标用于终端水印），打包 Inter + JetBrains Mono（OFL，latin 子集），系统字体兜底。

## Non-goals

- 不做多窗口、分屏、标签拖拽重排、会话持久化与恢复。
- 不做完整分组管理（新建空分组、分组改名、删除分组）；分组随首个会话出现、空组自动消失。
- 不做全局搜索 / 命令面板 / 工作区导航 / 头像。
- 不接管终端输入，不改 readline、密码提示、全屏程序与 Enter 语义。
- 不改 SSH 认证、连接池、known_hosts、传输协议；不做 macOS 原生交通灯。
- 不引入 UI 框架，不做主题切换（只交付深色）。

## Capabilities

### New Capabilities

- `workbench-shell`: 单窗口无标题栏外壳——三栏布局与尺寸、品牌标识、无边框窗口与自绘三键、拖拽区、两侧折叠与宽度拖拽、状态栏位置、设计令牌与打包字体
- `session-rail`: 会话栏——分组聚合与折叠、标签状态点与选中态、会话操作（新建/切换/关闭/改名/移动到分组）、窄条折叠态、底部工具行（折叠/设置/主机）
- `terminal-context`: 上下文栏——会话名/路径/git 分支/连接状态，以及当前输入行高亮与终端主题配色
- `completion-popover`: 补全候选浮层——显示内容与上限、模糊高亮、↑↓/Tab/Esc/点击键位，以及「Enter 永不受候选」的既有约定
- `file-panel`: 文件面板——远端 SFTP 与本机 fs 双数据源、头部五操作、目录树与 git 单字符标记、折叠与宽度、右键菜单与底部状态条、错误与超时降级
- `system-metrics`: 系统指标——CPU/内存/RTT 采集口径与频率、本地会话 RTT 为 `—`、阈值与着色、失败降级

### Modified Capabilities

（无：`openspec/specs/` 目前为空。`cmdpower-mvp` 尚未归档，其 `remote-file-panel` 与 `input-hints` 两个能力的相关要求将由本变更的 `file-panel` / `completion-popover` 承接；两者不应同时归档，若需保留 MVP 能力线，归档前应先做一次能力合并决策。）

## Impact

- **代码**：`src/renderer/src` 外壳重构（`App.tsx` 拆出 `useSessionRuntime`/`useTabs` 与新壳组件，删除 `SessionSidebar.tsx`，`FilePanel.tsx` 拆为 `FilesPane` + `TreeView`），`styles.css` 换设计令牌；`src/main` 新增 `localfs/`、`git/`、`ssh/exec.ts`、`metrics/`、`window.ts`；`src/shared/ipc.ts` 扩展契约；`src/preload` 扩展白名单；新增 `assets/`（logo、字体）。
- **依赖**：无新增运行时依赖，不引入 UI 框架；字体以静态资源打包（OFL）。
- **接口**：新增 `localfs:*`、`git:status`、`window:*`、`metrics:update` 等通道；`session:openLocal` 追加 `cwd`；`hints` 增加候选视图导出（不改按键决策）。
- **设置**：新增 `filesCollapsed`、`collapsedGroups`、`recentGroups`、`watermarkEnabled`；`sidebarCollapsed` 语义由「隐藏」改为「窄条」；旧设置向后兼容。
- **测试**：vitest 补分组/阈值/git 解析/本地 fs/采样器/候选视图用例；Playwright e2e 迁移旧选择器（`panel-resize` 的「六按钮」断言改为五操作），新增分组、本地文件面板、状态栏、品牌区、窗口三键用例。
- **安全面**：新增本机文件读写与远端命令执行（仅固定命令：git 与探测），仍无遥测、无自有服务端；渲染进程权限模型不变。
