# 会话栏改造：左侧可收起会话栏 + 渐变新建按钮

| 项 | 值 |
|---|---|
| 日期 | 2026-12-09 |
| 规模 | N |
| 改动文件 | `src/renderer/src/App.tsx`（修改）、`src/renderer/src/SessionSidebar.tsx`（新增）、`src/renderer/src/TabBar.tsx`（删除）、`src/renderer/src/styles.css`（修改）、`src/renderer/src/file-panel-width.ts`（修改）、`src/shared/ipc.ts`（修改）、`src/main/store/settings.ts`（修改）、`tests/e2e/session-sidebar.spec.ts`（新增）、`tests/e2e/{tabs,panel-resize,panel-binding,settings,real-target,transfer-close}.spec.ts`（修改）、`tests/unit/{file-panel-width,settings-store}.test.ts`（修改）、`README.md`、`docs/acceptance-checklist.md`（修改） |
| 验证 | 已通过：`pnpm typecheck`、`pnpm exec eslint src tests`、`pnpm test`（298 用例）、`pnpm exec electron-vite build`、`pnpm exec playwright test`（21 passed / 5 skipped，exit 0）；未覆盖：Linux/macOS、WebGL 渲染路径的像素级观感、高对比度模式 |

## 改了什么

横向标签栏换成**可收起的左侧会话栏**：顶部是渐变「新建会话」按钮（打开主机对话框），下面是纵向会话列表（状态点 + 名称 + 连接目标，双击改名、× 关闭）；顶栏左侧 ☰ 或 Ctrl+Shift+B 收起后终端占满工作区，收起状态写入 `settings.json` 并在重启后保留。顺带把文件面板宽度上限从「视口 60%」改成「工作区 60% 且给终端留 360px」，避免侧栏占掉宽度后窄窗口把终端压没。

## 影响面

- 直接调用方：`src/renderer/src/App.tsx:545`（`app__body` 行布局）、`App.tsx:546`（渲染 `SessionSidebar`）、`App.tsx:387` 与 `App.tsx:411`（拖动/键盘夹取面板宽度，入参由视口宽改为工作区宽）、`App.tsx:91` 的工作区宽度 state 由 `App.tsx:174` 的 `ResizeObserver` 驱动。
- 直接调用方（主进程）：`src/main/store/settings.ts:96` 对新增的 `sidebarCollapsed` 做布尔回落；`src/shared/ipc.ts:219` 的类型与 `:250` 的默认值被 `DEFAULT_APP_SETTINGS` 全量消费方（设置弹窗、测试）共享。
- 间接影响：收起/展开会改变 `main.workspace` 宽度，既有 xterm `ResizeObserver`（`src/renderer/src/terminal/TerminalView.tsx:140`，未改）会自动 fit；e2e 选择器同步改名——`新建会话`、`tablist[aria-label=会话]`、`关闭会话` 对话框（`tests/e2e/{tabs,panel-binding,settings,real-target,transfer-close}.spec.ts`）。
- 未确认的调用方：`grep -rn "TabBar" src tests` 无命中（组件与引用一并删除）；`grep -rn "filePanelMaxWidth" src` 只命中 `App.tsx` 与单测。

## 实现核心

1. **布局：先让终端宽度变化走既有通道，不给侧栏做宽度动画。** `App.tsx:545` 用 `.app__body` 包住「侧栏 + 工作区」，侧栏常挂载、收起用 `hidden`（`SessionSidebar.tsx:40` + `styles.css:114` 的 `.sidebar[hidden]`），所以 xterm 只在 ResizeObserver 触发的既有路径里 fit；侧栏内容只做 140ms 淡入（`styles.css` 的 `sidebar-in`，`prefers-reduced-motion` 下关闭），不改变布局宽度。
2. **面板上限跟着可用空间走，而不是跟着窗口走。** `file-panel-width.ts:7` 新增 `FILE_PANEL_TERMINAL_MIN_WIDTH = 360`，`filePanelMaxWidth(availableWidth)` 取 `min(1200, 可用宽 60%, 可用宽 - 360)`；`App.tsx:115-116` 用工作区宽（已扣掉侧栏）调它，侧栏收起/展开、窗口缩放自动重算，窄窗口不会只剩几十像素终端。
3. **收起状态只在启动读回时应用，交互即时。** `App.tsx:360` 先改本地 state 再写 `settings:update`（`App.tsx:368` 的 `toggleSidebar`），`App.tsx:149` 在启动加载设置时应用落盘值、之后不再跟随时回显（避免快速连点被 IPC 回波拽回）；快捷键在 `App.tsx:371` 起，用 Ctrl+Shift+B 而非 Ctrl+B——后者是 tmux 前缀键（`tests/e2e/real-target.spec.ts` 里就按 Ctrl+B 进 tmux）。
4. **分隔条拖动不再依赖指针捕获。** `App.tsx:411` 在 pointerdown 时把 `pointermove/pointerup/pointercancel` 挂到 window（`App.tsx:445`），拖动期间指针离开 5px 宽的分隔条也能继续，`App.tsx:399` 负责摘监听；原实现用 `setPointerCapture`，在本机 Playwright/Electron 合成输入下会丢捕获，导致拖动偶发「只走一步」（见风险）。

## 流程

```mermaid
graph LR
  App["App.tsx 布局/状态"] --> Sidebar["SessionSidebar.tsx 新增"]
  App --> Width["file-panel-width.ts 上限规则"]
  App --> Types["shared/ipc.ts AppSettings"]
  Types --> Store["main/store/settings.ts 规范化"]
  Store --> JSON[("settings.json")]
  App --> CSS["styles.css 令牌/侧栏/新建按钮"]
  App -.-> Terminal["terminal/TerminalView.tsx 未改"]
  App -.-> Panel["FilePanel.tsx 未改"]
```

收起/展开的路径：

```mermaid
flowchart TD
  Trigger["顶栏 ☰ / Ctrl+Shift+B"] --> Toggle["App.tsx toggleSidebar"]
  Toggle --> Local["setSidebarCollapsed → aside hidden"]
  Toggle --> Persist["updateSettings sidebarCollapsed"]
  Persist --> IPC["IPC settings:update"]
  IPC --> Store["SettingsStore.normalizeSettings"]
  Store --> File[("settings.json")]
  IPC --> Echo["setSettings 回填"]
  Echo --> Local
  Local --> Wide["main.workspace 变宽"]
  Wide --> Observe["App.tsx workspaceWidth ResizeObserver"]
  Observe --> Clamp["filePanelMaxWidth 重算"]
  Wide -.-> Fit["xterm ResizeObserver 重新 fit 未改"]
```

```mermaid
sequenceDiagram
  participant U as 用户
  participant App as App.tsx
  participant Side as SessionSidebar
  participant IPC as preload api
  participant Main as SettingsStore
  U->>App: 点 ☰ 或 Ctrl+Shift+B
  App->>App: setSidebarCollapsed(next)
  App->>Side: hidden=true 立即收起
  App->>IPC: settings:update {sidebarCollapsed}
  IPC->>Main: normalizeSettings + 写盘
  Main-->>App: 完整 AppSettings
  App->>App: setSettings 回填本地状态
```

## 风险与未验证项

- **分隔条拖动的环境差异（已修）**：原实现靠 `setPointerCapture`，在本机 Playwright/Electron 合成输入下会丢捕获，e2e 偶发「拖动只走一步」（面板只变 15/60px 或完全不动）。用 `git stash` 回到改动前代码同样复现（`panel-resize` repeat-each 3：5 failed / 1 passed），属既有实现问题；本次把移动/抬起改为 window 监听后，`panel-resize + tabs + session-sidebar` 连续 3 轮全通过、全量套件 21 passed。仍建议在真实鼠标长拖、多屏/缩放环境下补一次手测。
- **渐变观感**：只在本机 Windows 11、100% 缩放下截图检查；墨色字与渐变两端的对比度按 WCAG 公式估算约 8.1:1 / 5.5:1，未用测量工具验证；高对比度/强制色模式未测。
- **侧栏宽度固定 244px，不可拖拽**；900px 最小宽 + 侧栏 + 文件面板全开时终端约 350px（约 35 列），可收起但没有自动收起策略。
- **收起状态只在启动时读回**：运行中切换以后本地状态为准，设置回显不再覆盖；这也意味着如果设置文件在运行期被外部改写，界面不会跟随（应用内没有这条路径）。未做多窗口/多实例共享状态的验证。
- 仅 Windows 验证；Linux/macOS 未构建验收。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm typecheck` | 通过（exit 0） |
| `pnpm exec eslint src tests` | 通过（exit 0；`pnpm lint` 全仓会扫到未入库的 `.scratch/*.cjs` 本地探针，属环境残留，非本次改动） |
| `pnpm test` | 通过：30 个测试文件 / 298 用例 |
| `pnpm exec electron-vite build` | 通过 |
| `pnpm exec playwright test` | 通过：21 passed / 5 skipped（3 real-target 缺真实目标、2 packaged 缺 release 产物），exit 0 |
| `pnpm exec playwright test tests/e2e/panel-resize.spec.ts tests/e2e/tabs.spec.ts tests/e2e/session-sidebar.spec.ts`（连续 3 轮） | 每轮 4/4 通过（拖动改造后专项回归） |
| 截图 | `shot-session-sidebar.png`、`shot-session-sidebar-collapsed.png`、`shot-session-sidebar-narrow.png`（本机 Electron 实拍） |
