# 应用级浅色主题与「冷雾纸面」配色

| 项 | 值 |
|---|---|
| 日期 | 2026-12-17 |
| 规模 | N（跨主进程、preload、共享契约、渲染层令牌/样式/终端主题与测试；无新依赖、无设置 schema 变更） |
| 改动文件 | 主进程：`src/main/index.ts`、`src/main/ipc.ts`、`src/main/store/settings.ts`、`src/main/window.ts`、`src/main/window-theme.ts`（新增）；预加载/共享：`src/preload/index.ts`、`src/shared/ipc.ts`、`src/shared/theme.ts`（新增）；渲染层：`src/renderer/src/App.tsx`、`SettingsDialog.tsx`、`KnownHostsDialog.tsx`、`shell/BrandLockup.tsx`、`terminal/theme.ts`、`styles.css`、`styles/{tokens,base,ctxbar,rail,statusbar,files,terminal,completion,dialogs,shell}.css`；测试：`tests/helpers/theme-harness.ts`（新增）、`tests/e2e/theme.spec.ts`、`theme-rail-status`、`theme-files-tools`、`theme-overlays`、`theme-startup`、`theme-consistency`、`terminal-light-palette`（新增）与 `settings`/`settings-nav`/`shell`/`terminal`/`hints`/`ui-size`/`tests/unit/settings-store.test.ts`、`tests/unit/terminal-theme.test.ts`（修改）；文档：`README.md`、`GLOSSARY.md`、`openspec/specs/workbench-shell/spec.md`、`terminal-session/spec.md`、`terminal-context/spec.md` |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`pnpm test`（45 files / 585 tests）、`electron-vite build`、完整 Playwright e2e（88 passed / 4 skipped）；另有 57 张 1280×800 / 960×640 深浅主题截图目检。未覆盖：3 个真实 Linux 目标用例与 1 个静默安装用例（既有默认 skipped）、真实 WebGL 像素级断言与其它操作系统 |

## 改了什么

设置里现在只有一项**应用主题**（深色 / 浅色，默认深色，沿用原有 `theme` 字段）：在设置「外观」中切到浅色，画布、会话栏、上下文栏与自绘窗口三键、文件面板、终端及其中工具条、状态栏、全部弹框与嵌套确认、右键菜单、补全浮层、滚动条、空/错/禁用/选中/焦点态，以及启动首帧和窗口原生底色全部一起切换；切回深色恢复深色基线。终端和所有 portal 浮层跟随同一个选择，不再是“只有终端变白”。

浅色主题「冷雾纸面」以 `#f7f8fa` 为画布、`#edf2f1` 雾青会话栏、`#f1f5f3` 纸灰文件区、`#ebf0ee` 青石状态栏；文字从深墨 `#1c2b29` 到弱辅助 `#5b6e6a`，强调色使用 `#14735f` 深翡翠，语义状态为 `#166f50` / `#825410` / `#a84237` / `#2b6580`。控件边界单独使用 `#788c88`，装饰分隔线使用 `#d7e1de` / `#c3d0cc`；面板靠色阶分组，弹框/菜单/补全用近白表面、轻遮罩与更软的环境色阴影。

同时修复了浅色下几处低对比细节：为选中的文件/目录行补 2px 非文本选中指示条（不改变行盒尺寸），辅助文字改用 `--ink-aux`，补全虚影与分栏/会话栏宽度手柄的透明度调成按主题取值，并让已知主机的读取失败提示真正套用统一错误样式（原先引用了不存在的类名）且以 `role="alert"` 暴露。终端浅色色板重新调过对比度，搜索命中仍保持黄底深字。

## 影响面

- 主题入口：`src/renderer/src/App.tsx:170-173` 把应用主题写到 `document.documentElement.dataset.theme`；`src/renderer/src/styles/tokens.css:21` 是默认深色基线、`:135` 是 `:root[data-theme='light']` 覆盖并同时设置 `color-scheme`。所有弹框与菜单 portal 到 body 后继承同一组 CSS 变量，不存在各区域独立主题分支。
- 设置与契约：`src/renderer/src/SettingsDialog.tsx:13,225` 使用「外观 / 应用主题」；`src/shared/ipc.ts` 把主题类型改为 `AppTheme`，`src/main/store/settings.ts:99` 仍只接受 `dark|light`，缺省/非法回落深色，字段名、默认值、设置文件名与存储格式不变。
- 窗口启动：`src/main/index.ts:84-85` 建窗前读取主题；`src/main/window.ts:76-79` 提供只读同步首帧查询；`src/preload/index.ts:48-77` 在任何页面脚本前写入根元素 `data-theme`；`src/renderer/src/App.tsx:95` 初值沿用它。`src/main/ipc.ts:468-471` 在设置更新成功后调用 `window-theme.ts` 的 `applyWindowTheme` 同步窗口底色；原生底色唯一 TS 来源是 `src/shared/theme.ts:7` 的 `APP_WINDOW_BACKGROUND`（由 `window-theme.ts` 与 `terminal/theme.ts` 共同消费）。
- 终端：`src/renderer/src/terminal/theme.ts:17-50` 的深色与浅色色板仍由同一 `settings.theme` 驱动；浅色 ANSI 全部 ≥4.5:1、仍保持色相与 bright/base 层级，深色色板值未变。搜索期仍只覆盖选区为 `#ffd400/#111318`（`theme.ts:70-78`）；当前行底色仍为 xterm 可接受的 `#RRGGBB`。
- 品牌：`src/renderer/src/shell/BrandLockup.tsx:28-31,79` 只让 `cmdpower` 字标渐变消费 `--brand-word-from/to`，图形标/终端水印的 `BrandMark` 原色、轮廓和符号均未改；浅色字标使用深墨到深青绿，深色保持原白到浅蓝。
- 不改业务：会话/连接、文件操作、输入提示、终端回显、状态栏指标、弹框交互、窗口布局、字体族/字号/行高、尺寸大小档位与设置保存时机均未改；无新增依赖、状态库或设置字段。
- 未确认的调用方：`AppTheme`/`AppSettings.theme` 的 TypeScript 消费点已由 `tsc --noEmit` 全量覆盖；没有其他非 TS JSON 设置消费方需要迁移。

## 实现核心

1. **单一语义来源。** `src/renderer/src/styles/tokens.css:21` 是默认深色、`:135` 是浅色覆盖；组件只 `var(--...)`，不再保留旧 `styles.css` 的第二套 `:root` 调色板或 `color-scheme: dark`。令牌覆盖表面、五级墨色、辅助文字、强调及淡底、状态色、控件/装饰边界、悬停/按压/选中叠层、遮罩、阴影、滚动条、品牌字标与终端工具条等角色；源码里颜色字面量只留在令牌、品牌资产和终端色板。
2. **主题挂在根元素，热切换不遍历组件。** `App.tsx:170-173` 的 effect 写 `dataset.theme`；CSS 在同一选择器里切换 `color-scheme`，原生下拉、滚动条、弹框和补全浮层同时重算。设置更新沿用 `App.updateSettings` 串行队列与原有设置 IPC。
3. **首帧从主进程一路传到 preload。** 建窗前读取已保存主题 → `window-theme.ts` 记住当前主题并给 `BrowserWindow` 初始底色 → `window.ts` 监听单向同步 `theme:startup` → `preload/index.ts` 在任何页面脚本前写 `document.documentElement.dataset.theme`（根尚未出现时用 MutationObserver + DOMContentLoaded 兜底）→ `App` 初值读取已写好的主题，避免用默认深色覆盖已加载浅色。运行时设置更新成功后主进程同步 `setBackgroundColor`。没有内联脚本，生产 CSP 未改宽。
4. **终端色板与界面令牌对齐。** 浅色 ANSI 全部加深到至少 4.5:1，red/green/yellow 分别与浅色界面 `--err/--ok/--warn` 等值；光标用 `--accent` 深青绿，普通选区 `#cbdcee`、当前行 `#eaf0f5`，搜索黄不变量保留。浅色背景/光标描边与窗口底色共用 `APP_WINDOW_BACKGROUND`，CSS 无法 import TS 的 `--bg-window` 保留同值字面量并在 `tokens.css:25` 注明同步来源，由 e2e 约束。
5. **可读性按真实合成结果验收。** 真实 Electron e2e 在渲染结果上校验浅色正文/次级文字 ≥4.5:1、关键控件边界/焦点/选中 ≥3:1，覆盖叠层辅助字、补全来源/虚影、选中文件行、目录行、会话行、状态栏阈值与品牌字标；共用的颜色解析、alpha 合成、对比度计算和启动/切换辅助集中在 `tests/helpers/theme-harness.ts`，没有测试专用生产 API。
6. **审计收口而不是只换底色。** 最终票对全部 CSS/TSX 做色彩字面量扫描、逐表面截图与两窗口尺寸（1280×800、960×640）检查；收口了 5 个未被消费的令牌，保留 `--err-border` 等真实角色，并把选中文件行无足够非文本指示、辅助字在叠层上低于 4.5:1、虚影/分栏焦点手柄在浅色下过淡等缺口补齐。

## 架构

```mermaid
flowchart LR
  SettingsDialog["SettingsDialog.tsx（改）"] --> App["App.tsx（改）"]
  App --> Tokens["styles/tokens.css（改）"]
  Tokens --> BaseCss["styles/base.css（改）"]
  Tokens --> DialogCss["styles/dialogs.css（改）"]
  App --> TerminalTheme["terminal/theme.ts（改）"]
  TerminalTheme --> SharedTheme["shared/theme.ts（新增）"]
  MainIndex["main/index.ts（改）"] --> WindowTheme["main/window-theme.ts（新增）"]
  MainIpc["main/ipc.ts（改）"] --> WindowTheme
  Window["main/window.ts（改）"] --> WindowTheme
  Window --> Preload["preload/index.ts（改）"]
  WindowTheme --> SharedTheme
  Brand["shell/BrandLockup.tsx（改）"] --> Tokens
```

## 流程

```mermaid
flowchart LR
  Dialog["SettingsDialog.tsx"] -->|onChange| App["App.tsx updateSettings"]
  App --> Store["main/store/settings.ts"]
  Store --> Handler["main/ipc.ts settingsUpdate"]
  Handler --> WindowTheme["main/window-theme.ts"]
  WindowTheme --> Win["BrowserWindow"]
  Handler --> App
  App --> Root["html[data-theme]"]
  Root --> Tokens["styles/tokens.css"]
  App --> Xterm["terminal/xterm.ts（未改）"]
  Xterm --> Palette["terminal/theme.ts"]
  Tokens --> DialogCss["styles/dialogs.css 等（改）"]
```

```mermaid
sequenceDiagram
  participant Main as main/index.ts
  participant Store as SettingsStore
  participant WindowTheme as window-theme.ts
  participant Window as main/window.ts
  participant Preload as preload/index.ts
  participant Root as documentElement
  participant App as App.tsx
  Main->>Store: read()
  Store-->>Main: saved.theme（读取失败则 dark）
  Main->>WindowTheme: applyWindowTheme(undefined, theme)
  Main->>Window: createMainWindow()
  Window->>WindowTheme: windowBackground(currentWindowTheme())
  Window->>Preload: 加载页面
  Preload->>Window: sendSync(theme:startup)
  Window-->>Preload: currentWindowTheme()
  Preload->>Root: dataset.theme = theme
  Root-->>App: 初始 state 读取 dataset.theme
```

## 风险与未验证项

- **深色不是逐像素原值。** 深色默认主题、结构和主要配色保持，但把原先各组件写死的字色/透明度归一为语义令牌时，少数深色值有轻微统一（如状态栏图标、分组计数、rail 滚动条与重命名输入底、文件辅助字色、文件/弹框部分边框与 footer 叠层、弹框 footer 透明度、补全/菜单阴影）。这些是规范化后的对比度/层次微调，经深色 e2e 与截图复核无功能或布局回归；其中少数旧 e2e 的硬编码深色期望已同步为新值。
- **既有 hints 时序偶发仍会出现。** 全量 e2e 最终一轮为 88 passed / 4 skipped / exit 0，但在最终修复前的多轮里 `hints.spec.ts:386` 与 `:428` 曾间歇失败，单独或下一轮又通过，在未改动的基线 `master`/集成分支上也复现；不属本次主题改动引入。本次新加的 `theme-startup` 首帧探针曾因 rAF 早于读取而偶发 `unset`，已改为等探针跑完五帧观察窗口后再断言（保留完整 `seen` 序列与首帧校验），连续两轮 45/45 通过，最终全量也通过。
- **首帧是探针验证，不是屏幕录像。** 用真实 Electron 重载后记录 `data-theme` 首次出现/变化、DOMContentLoaded、load、rAF 与窗口底色、CSP 违规来验证；没有做逐帧屏幕录制或像素级首帧证明。
- **跳过项未补测。** 4 个 skipped 为既有 `real-target` 3 个真实 Linux 目标用例（默认跳过）与 `packaged` 1 个静默安装用例；本次只在 Windows Electron 45.5.0 实测，未验证 macOS/Linux、非 100% 显示缩放。截图是真实 Electron 的 1280×800 / 960×640 两种窗口、深浅两套、14 类状态（共 57 张，存于忽略目录 `.scratch/app-light-theme/screenshots/`）的人工目检，未作为像素快照基线入库；`KnownHosts` 列表把主机/算法/指纹挤在同一行的旧布局问题不属主题，未修。
- **终端非正文色不做全量 4.5 承诺。** 浅色 ANSI 已全部 ≥4.5:1；深色保留原有较低对比的提示/次要色作为基线。浅色滚动条 thumb 仍沿用既有低对比令牌（约 1.5:1，悬停约 2.1:1），规范未把滚动条滑块纳入关键控件 3:1 硬门槛，未为了它扩大改动。
- **`pnpm` 环境噪声。** 各 worktree 通过 junction 复用主 `node_modules`，pnpm 会打印 hoist/verifyDeps 非致命提示；`pnpm test` 还打印 node-pty `AttachConsole failed` 辅助进程 stderr，但退出码与测试计数正常。所有最终验证在真实主工作区集成分支上重跑确认。

## 验证证据

| 命令 / 检查 | 结果 |
|---|---|
| `pnpm typecheck` | 通过，exit 0 |
| `pnpm lint` | 通过，exit 0 |
| `pnpm test` | 通过：45 个测试文件、585 个测试（单测 + 进程内集成） |
| `pnpm exec electron-vite build` | 通过，main / preload / renderer 均构建成功 |
| `pnpm exec playwright test tests/e2e/theme-startup.spec.ts --repeat-each=15` | 稳定化探针后连续两轮各 45/45 通过（共 90/90） |
| `pnpm exec playwright test` | 最终全量通过：92 个用例中 **88 passed，4 skipped，0 failed**，约 5.8 分钟，exit 0；含六个主题 e2e、终端浅色色板、设置、会话栏、文件面板、弹框、提示回归 |
| 人工截图复核 | 1280×800 与 960×640 × 深/浅 × workbench、settings 四分类、主机、known-hosts 及嵌套确认、右键菜单、补全、折叠窄条、空目录、错误态等 57 张；工作台浅色无深色孤岛，设置/主机/菜单/补全/折叠等已目检协调，无溢出遮挡 |
