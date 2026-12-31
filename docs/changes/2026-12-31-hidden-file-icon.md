# 隐藏文件开关图标与状态强化

| 项 | 值 |
|---|---|
| 日期 | 2026-12-31 |
| 规模 | M |
| 改动文件 | 修改 `src/renderer/src/files/FilesPane.tsx`、`src/renderer/src/styles/files.css`、`tests/e2e/files-multi-select.spec.ts` |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`pnpm exec vitest run --maxWorkers=4`（777）、`pnpm exec electron-vite build`、`pnpm exec playwright test tests/e2e/files-multi-select.spec.ts`（2）；实际运行截图核对；未覆盖：浅色主题、SSH 面板、三档界面尺寸逐一截图 |

## 改了什么

文件面板状态条的隐藏文件开关不再使用「空心眼 / 睁眼只差瞳孔」的旧图标。关闭时显示带斜杠的眼睛，开启时显示实心瞳孔的睁眼，并套用强调色文字与底色；按钮新增 `aria-pressed` 暴露当前开关状态。点击仍切换隐藏项的显示，按钮文案、位置和目录树过滤行为不变。

## 影响面

- 直接调用方：`FilesPane.tsx:1012` 的 `StatusButton` 传入 `pressed={showHidden}`，其 `EyeIcon`（`:1288`）决定图标形态。
- 共享组件：`StatusButton`（`:1208`）新增可选 `pressed`；未传的其它状态条按钮不输出 `aria-pressed`，样式新增选择器只匹配 `[aria-pressed='true']`，上传、下载、收起按钮外观不变。
- 测试：`tests/e2e/files-multi-select.spec.ts:61` 复用 `hiddenToggle`，在切换前后断言 `aria-pressed` 为 `true` / `false`。
- 主进程、桥接与数据源：未改；目录树过滤逻辑（`FilesPane.tsx:331`）保持原样。

## 实现核心

1. **用形态而非细节表达状态。** `EyeIcon`（`FilesPane.tsx:1288`）关闭时画一条从左上到右下的斜杠（`M4 4l16 16`）穿过眼睛轮廓；开启时画 `r=3` 的实心瞳孔。即使在 15px 默认图标尺寸下，两种形态也能靠轮廓区分，而不是只靠有没有一个细圈。
2. **开启态不只换图形。** `StatusButton`（`:1208`）把可选 `pressed` 交给原生 `aria-pressed`；`files.css:402` 用 `[aria-pressed='true']` 给按钮套 `--accent-l` 与 `--accent-wash`，悬停切到 `--accent-wash-strong`。这是开关「真正开启」的持续视觉信号，同时让辅助技术读得到状态。
3. **沿用既有尺寸与主题体系。** 不改 `--icon-action`、按钮 24px 命中区、30px 状态条高度和任何新令牌；浅色/深色随现有 `--accent-*` 变量切换。

## 流程

```mermaid
flowchart LR
  Click["FilesPane.tsx<br/>StatusButton testid=files-status-hidden"] -->|"点击"| Toggle["setShowHidden(!showHidden)"]
  Toggle --> State["FilesPane.tsx<br/>showHidden"]
  State --> Icon["EyeIcon(open)<br/>斜杠闭眼 / 实心瞳孔睁眼"]
  State --> Pressed["StatusButton<br/>aria-pressed"]
  Pressed --> CSS["files.css<br/>[aria-pressed='true'] 强调色与底色"]
  State -.-> Filter["目录树按 isHidden 过滤（未改）"]
```

## 风险与未验证项

- 只在深色主题、1280×800、默认界面尺寸下的本地文件面板实际截图核对；浅色主题、SSH 面板、三档界面尺寸未逐一截图，理论上均由现有 `--accent-*`、`--icon-action` 变量驱动。
- 默认并发 `pnpm test` 在本机两次均在无关的 `tests/integration/sessions.test.ts`「输入回显」失败（776/777）；该文件单跑 15/15 通过，限 4 worker 的全量运行 777/777 通过，因此判为既有 PTY 并发偶发，未在本次改动中处理。

## 验证证据

| 命令 / 检查 | 结果 |
|---|---|
| `pnpm typecheck` | 通过 |
| `pnpm lint` | 通过 |
| `pnpm test`（默认并发） | 两次均 776/777；唯一失败为无关的 `sessions.test.ts` 输入回显 |
| `pnpm exec vitest run tests/integration/sessions.test.ts` | 通过（15 passed） |
| `pnpm exec vitest run --maxWorkers=4` | 通过（64 文件，777 tests） |
| `pnpm exec electron-vite build` | 通过 |
| `pnpm exec playwright test tests/e2e/files-multi-select.spec.ts` | 通过（2 passed） |
| 实际应用截图对比 | 深色 1280×800 本地文件面板：关闭为斜杠闭眼；开启为强调色底 + 实心瞳孔睁眼，`.env` 随开关出现；按钮 `aria-pressed` 与状态同步 |
