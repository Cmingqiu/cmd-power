# 终端外观「尺寸大小」三档滑块

| 项 | 值 |
|---|---|
| 日期 | 2026-12-17 |
| 规模 | N（新增用户设置，跨 13 个源码/样式文件与 2 个测试文件；无新依赖、无新分层） |
| 改动文件 | 修改：`src/shared/ipc.ts`、`src/main/store/settings.ts`、`src/renderer/src/App.tsx`、`src/renderer/src/SettingsDialog.tsx`、`src/renderer/src/styles/tokens.css`、`rail.css`、`ctxbar.css`、`statusbar.css`、`files.css`、`dialogs.css`、`completion.css`、`terminal.css`、`src/renderer/src/styles.css`、`tests/unit/settings-store.test.ts`、`GLOSSARY.md`；新增：`tests/e2e/ui-size.spec.ts`、`.birdview/architecture.json`、`.birdview/architecture.html`、`.birdview/activity.jsonl`、`.birdview/activity.html` |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`pnpm test`（45 files / 573 tests）、新增 `ui-size.spec.ts`（1 passed）、三档 1280×800 截图与 960×640 大档几何检查；全量 `pnpm test:e2e` 为 58 passed / 4 skipped / 2 failed，失败的两条为既有 hint 时序偶发，两个文件单独重跑通过；未覆盖：真实 Linux 目标 3 例与静默安装 1 例（既有跳过）、非 100% 系统缩放 |

## 改了什么

「设置 → 终端外观」新增「尺寸大小」三档滑块，位于「配色主题」之后、「回滚行数上限」之前。小档（默认）保持现有全部尺寸；中档、大档同时放大图标与界面文字，并让含文字的控件按档加高。切换通过既有设置写入链即时生效并落盘，重启后保留。终端字符字号仍只由原有「字号」数值控制。

### 三档尺寸表

图标（小 → 中 → 大，CSS 字盒 px）：窗口三键 / 弹框关闭 13 → 16 → 18；新建会话 / 栏底三键 / 文件头部五颗 / 文件状态条四颗 15 → 18 → 21；分组折叠箭头 12 → 14 → 16；会话关闭 × 10 → 12 → 14；分支 11 → 13 → 15；状态栏 Network / CPU / Memory 12.5 → 15 → 18；搜索放大镜 14 → 16 → 18；树行展开箭头 11 → 13 → 15；文件 / 目录 / 链接 14 → 16 → 18；折叠条展开箭头 16 → 20 → 24。紧贴字形的树行箭头容器（12 → 14 → 16）、文件类型容器与搜索放大镜容器随图标同步放大。

界面文字（小 → 中 → 大，`--ui-text-*` 令牌）：9 → 10.5 → 11.5；10 → 11.5 → 13；10.5 → 12 → 13.5；11 → 12.5 → 14.5；11.5 → 13 → 15；12 → 14 → 15.5；12.5 → 14.5 → 16；13 → 15 → 17；14 → 16 → 18；16 → 18.5 → 21。`.dialog code` 的 `0.92em` 继续相对父字号缩放。

含文字的固定高度（小 → 中 → 大，`round(nearest, 基准 px × --ui-scale, 1px)`）：会话分组头 28 → 32 → 36、会话行 29 → 33 → 38、重命名输入框 23 → 26 → 30、菜单项 30 → 35 → 39；分支/状态 pill 21 → 24 → 27；全局状态栏 28 → 32 → 36；文件跟随条 26 → 30 → 34、文件行 24 → 28 → 31、文件状态条 30 → 35 → 39、文件搜索条 34 → 39 → 44（输入框 22 → 25 → 29）；弹框头最小高 56 → 64 → 73、头部动作按钮 28 → 32 → 36、Esc 键帽 20 → 23 → 26、弹框按钮 32 → 37 → 42、输入/下拉最小高 34 → 39 → 44、文本域最小高 76 → 87 → 99、设置导航项 36 → 41 → 47、设置复选项最小高 34 → 39 → 44；补全候选行 31 → 36 → 40、键帽 16×14 → 18×16 → 21×18。纯图标按钮的命中区（18–30px）、栏宽、文件面板宽度、弹框宽度、设置左栏宽度均未改。

## 影响面

- 设置契约：`AppSettings` 新增必填 `uiSize: UiSize`，`DEFAULT_APP_SETTINGS` 出厂值 `'small'`（`src/shared/ipc.ts:264`、`:281`、`:330`）。主进程 `normalizeSettings` 用 `pick` 只接受 `small / medium / large`，缺失或非法字符串回落 `'small'`（`src/main/store/settings.ts:28`、`:100`）；旧 `settings.json` 不需要迁移。
- 渲染入口：`App` 的 effect 把 `settings.uiSize` 写到 `document.documentElement.dataset.uiSize`（`src/renderer/src/App.tsx:160-162`）。挂在 `html` 而非某个包裹层，是因为 `DialogShell` 用 portal 把弹框挂到 `body`，弹框里的关闭键、文字与设置滑块也要共享同一套尺寸变量。默认 `data-ui-size` 缺席或为 `small` 时令牌就是原值，所以未保存新字段的旧用户外观不变。
- 设置控件：`SettingsDialog` 增加 `UI_SIZE_OPTIONS` 与滑块 JSX（`src/renderer/src/SettingsDialog.tsx:18-22`、`:42-46`、`:234-260`），`onChange` 仍调用 App 传入的 `onChange`（`App.tsx:621-624` 挂载，实际是既有 `updateSettings`，`App.tsx:214`），走原有串行写入队列 → preload 的 `settings.update` → `main/ipc.ts:461` 的 `settingsUpdate` → `SettingsStore.update`。没有新增 IPC 通道或并发状态。
- 样式消费：`tokens.css:76-148` 定义三档 `--ui-text-9`…`--ui-text-16`、10 个 `--icon-*` 与 `--ui-scale`；字体声明从 8 个样式入口改为 `var(--ui-text-*)`；图标尺寸改用 `var(--icon-*)`（例如 `rail.css:69`、`:253`、`:375`，`ctxbar.css:78`、`:140`，`statusbar.css:35`，`files.css:66`、`:207`、`:231`、`:390`、`:530`）；含文字控件高度改用 `round(nearest, … * var(--ui-scale), 1px)`（`rail.css:226`、`:305`、`:421`、`:495`，`statusbar.css:6`，`files.css:103`、`:183`、`:326`、`:384`、`:410`，`dialogs.css:74`、`:109`、`:130`、`:240`、`:256`、`:294`、`:384`、`:534`、`:630`，`completion.css:38`、`:102-103`）。
- 不受影响：xterm 的 `fontSize` / `lineHeight`（仍来自 `settings.fontSize` / `lineHeight`，`src/renderer/src/terminal/xterm.ts:31-32`）、行内提示虚影、品牌标、状态点、git 状态字母、原生 checkbox/select 箭头与 `.scratch`/构建产物。新增 e2e 断言切到大档后 `window.__term.options.fontSize` 仍为 13。
- 未确认的调用方：`AppSettings` 是共享类型，`tsc --noEmit` 已覆盖所有构造/消费点；未再逐个检索非 TS 的 JSON fixture（设置测试只读默认值）。

## 实现核心

1. **一个设置字段，三处单一职责。** `UiSize` 与默认值只在 `src/shared/ipc.ts` 定义；主进程 `settings.ts` 只负责归一化与持久化；渲染层只负责把字段写到 `html[data-ui-size]`。滑块直接提交 `uiSize`，不引入新的 React context 或全局 store。
2. **显式字体令牌 + 倍率计算高度。** 字体按基准字号列出三档值，避免半像素取整在不同浏览器上的平票差异；控件高度用 `round(nearest, 基准 × --ui-scale, 1px)` 保持与字体同一倍率，三档分别为 1 / 1.15 / 1.3。`round()` 在本项目 Electron 45（Chromium）已由新增 e2e 的实际计算值验证。
3. **原生 range 三档吸附。** `<input type="range" min=0 max=2 step=1>`；`aria-labelledby` 指向可见标签「尺寸大小」，`aria-valuetext` 同步为「小 / 中 / 大」，右侧 `<output data-testid="ui-size-value">` 实时显示当前档位；轨道是 3 个等分刻度标签。键盘 Home / End / 方向键走原生行为。滑块自身样式在 `dialogs.css:657-741`，只覆盖全局暗色 form 规则必要的尺寸与外观。
4. **默认档是原状的回归保护。** 小档的字体与图标令牌值逐项等于旧 px 值，含文字高度经 `round(nearest, X × 1, 1px)` 后等于原值；原有的 `metrics.spec.ts` 11–14px 断言与全量 573 条单测在默认小档下均通过。新增 `tests/unit/settings-store.test.ts:160` 覆盖默认/三档持久化/缺失与非法回落；`tests/e2e/ui-size.spec.ts:191` 表驱动覆盖 14 类图标、13 类字体、10 类高度、滑块位置与标签、即时热生效、重启持久及终端字符字号不受影响。

## 架构

```mermaid
flowchart TB
  subgraph renderer["渲染层（改）"]
    Slider["SettingsDialog.tsx"]
    App["App.tsx"]
    Tokens["tokens.css"]
    Styles["rail.css / ctxbar.css / statusbar.css / files.css / dialogs.css / completion.css / terminal.css / styles.css"]
  end
  subgraph contract["共享契约与主进程（改）"]
    Types["shared/ipc.ts"]
    Normalize["main/store/settings.ts"]
  end
  Slider -->|onChange| App
  App -->|dataset.uiSize| Tokens
  Tokens -->|CSS 变量| Styles
  Types -->|AppSettings / UiSize| Slider
  Types -->|AppSettings / UiSize| App
  Types -->|默认值 / UiSize| Normalize
  StoreTest["tests/unit/settings-store.test.ts"] -.->|归一化断言| Normalize
  E2E["tests/e2e/ui-size.spec.ts"] -.->|启动应用并断言| Slider
```

## 流程

```mermaid
flowchart LR
  Slider["SettingsDialog.tsx：ui-size__range onChange"] --> Patch["props.onChange({ uiSize })"]
  Patch --> Queue["App.tsx：updateSettings 串行写入（未改）"]
  Queue -.->|api.settings.update| IPC["main/ipc.ts settingsUpdate（未改）"]
  IPC -.->|patch| Norm["settings.ts：normalizeSettings（新增 uiSize 校验）"]
  Norm --> Saved["settings.json 写入 uiSize"]
  Norm --> State["App.tsx：setSettings"]
  State --> Effect["App.tsx useEffect：写 html[data-ui-size]（新增）"]
  Effect --> Vars["tokens.css：:root[data-ui-size] 三档变量"]
  Vars --> Paint["字体 / 图标 / 含文字控件高度同步更新"]
```

设置落盘仍走既有 `updateSettings` 串行队列与一次 IPC 往返，没有新增并发流程，因此不另画时序图。

## 风险与未验证项

- **全量 e2e 未全绿，命中既有 hint 时序偶发。** 本轮 `pnpm test:e2e`：58 passed / 4 skipped / 2 failed，失败为 `hints.spec.ts:386`（SSH 退格后提示恢复）与 `ssh-terminal-hint-persistence.spec.ts:154`（SSH 行编辑后提示恢复）。两者单独重跑：`hints.spec.ts` 7 passed、`ssh-terminal-hint-persistence.spec.ts` 3 passed；同样的 hint 偶发在上一份 `docs/changes/2026-12-17-dialog-surface.md` 的「风险与未验证项」已记录。本轮未改 hint/终端回显逻辑，失败用例在默认小档、未打开设置的独立进程中也会出现；但因此不能宣称全量 e2e 稳定全绿。
- 既有跳过项未补测：`real-target.spec.ts` 3 例真实 Linux 目标、`packaged.spec.ts` 1 例静默安装；本轮只在本机 Windows Electron 45.5.0 验证。未测非 100% 系统缩放（验收约定为 100% 默认窗口 1280×800 加 960×640 极端窗口抽查）。
- 在 960×640、大档、rail 220 与文件面板 220 的最窄组合下：没有元素越出视口；`settings-panel` 在 550px 高的弹框内可滚动（内容 558px / 视口 475px），滑块与关闭键都可见；上下文栏标题、文件面板标题与根路径按既有省略号规则更早截断。这是宽度不变、字体变大的有意取舍，用户仍可拖宽面板或收起侧栏。
- 图标绘制路径的 viewBox 占比不同（如关闭 × 只占 10/24、分组箭头只占 7/24），放大后可见大小的相对差异保持现状，未逐个重画路径或做光学补偿。
- 本轮字体与控件高度的变量覆盖了 8 个样式入口原有的 62 条 `font-size` 声明（另新增滑块刻度的 1 条 `--ui-text-10-5`）与 25 条 `round(...)` 声明（含高度、`min-height`、键帽尺寸与键帽 `min-width`）；未新增设计令牌文件之外的抽象。

## 验证证据

| 命令 / 检查 | 结果 |
|---|---|
| `pnpm vitest run tests/unit/settings-store.test.ts`（实现前） | 失败：`expected undefined to be 'small'`（新增测试先红） |
| `pnpm test:e2e tests/e2e/ui-size.spec.ts`（实现前） | 失败：`html[data-ui-size]` 期望 `small`、实际 `null`（先红） |
| `pnpm typecheck` | 通过，无输出 |
| `pnpm lint` | 通过，无错误 |
| `pnpm test` | 通过：45 files / 573 tests；stderr 仍打印既有 node-pty `AttachConsole failed` 噪声 |
| `pnpm test:e2e tests/e2e/ui-size.spec.ts` | 通过：1 passed（9.1s）；覆盖三档的 14 类图标宽度、13 类字体字号、10 类高度、滑块默认值/键盘/持久化 |
| `pnpm test:e2e` | 58 passed / 4 skipped / 2 failed（5.1 分钟）；新增 `ui-size.spec.ts` 通过；两条失败见风险 |
| `pnpm exec playwright test tests/e2e/hints.spec.ts` | 通过：7 passed（49.9s） |
| `pnpm exec playwright test tests/e2e/ssh-terminal-hint-persistence.spec.ts` | 通过：3 passed（16.2s） |
| `.scratch/ui-size-shots.mjs` | 1280×800 三档 settings 与 shell 截图、大档主机弹框截图：小档对照原样，中/大档字号与图标逐档变大，控件无裁切重叠；截图为 `.scratch/ui-size/*.png`（未入库） |
| `.scratch/ui-size-audit.mjs` | 960×640 大档 + 两栏 220px：越界元素 0 个；设置面板 558 > 475 可滚动，滑块 rect 完整位于视口；rail-column 的 3px `scrollWidth` 来自既有右缘拖宽手柄负偏移，非新增问题 |

Birdview 快照：`.birdview/architecture.html`（project `cmdpower`，map `cmdpower-system`，revision 1，8 modules / 10 relationships，zh）；流程图与活动记录见 `.birdview/activity.html` / `.birdview/activity.jsonl`；本机以 headless Edge 渲染截图核对，未做可见浏览器标签页预览。
