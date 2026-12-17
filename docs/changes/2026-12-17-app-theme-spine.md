# 应用主题主链路与终端区域浅色

| 项 | 值 |
|---|---|
| 日期 | 2026-12-17 |
| 规模 | N |
| 改动文件 | `src/renderer/src/styles/tokens.css`、`src/renderer/src/styles.css`、`src/renderer/src/styles/base.css`、`src/renderer/src/styles/ctxbar.css`、`src/renderer/src/styles/terminal.css`、`src/renderer/src/styles/rail.css`、`src/renderer/src/styles/shell.css`（修改）；`src/renderer/src/App.tsx`、`src/renderer/src/SettingsDialog.tsx`、`src/shared/ipc.ts`、`src/main/store/settings.ts`、`src/renderer/src/terminal/theme.ts`（修改）；`tests/e2e/theme.spec.ts`（新增）；`tests/e2e/hints.spec.ts`、`tests/e2e/settings.spec.ts`、`tests/e2e/settings-nav.spec.ts`、`tests/e2e/shell.spec.ts`、`tests/e2e/terminal.spec.ts`、`tests/e2e/ui-size.spec.ts`、`tests/unit/settings-store.test.ts`（修改）；`README.md`、`GLOSSARY.md`、`openspec/specs/workbench-shell/spec.md`、`openspec/specs/terminal-session/spec.md`、`openspec/specs/terminal-context/spec.md`（修改） |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`pnpm test`（45 files / 581 tests）、两组相关 Playwright e2e（34 passed）；未覆盖：全量 e2e、02–07 专属表面与 06 首帧链路 |

## 改了什么

设置里的「终端外观」分类改为「外观」，「配色主题」改为「应用主题」；选择浅色后，根元素 `data-theme`、原生 `color-scheme`、画布、上下文栏、自绘窗口三键、终端宿主留白和 xterm 画布即时切到「冷雾纸面」浅色。仍只使用原有 `settings.theme` 一个字段，默认深色、缺失或非法值回落深色，重启与新标签保持浅色，切回深色恢复基线。

同时把旧 `styles.css` 中同时生效的第二套 `:root` 调色板移除，所有旧变量引用改成语义令牌；`tokens.css` 建立完整的深色基线 + `[data-theme='light']` 覆盖，覆盖表面、五级墨色、强调、状态、装饰/控件边界、悬停/按压/选中叠层、焦点、滚动条、遮罩、浮层阴影与渐变角色。

## 影响面

- 直接入口：`src/renderer/src/App.tsx:168` 把 `settings.theme` 写到 `document.documentElement.dataset.theme`；`src/renderer/src/SettingsDialog.tsx:13`、`:182`、`:225` 更新分类与字段文案。
- 令牌消费：`ctxbar.css` 的上下文栏与三键、`base.css` 的焦点与滚动条、`terminal.css` 的终端宿主/搜索/提示、`styles.css` 的通用控件和旧文件区规则改成语义令牌；`rail.css` 的栏底色改用 `--bg-rail`。
- 终端热生效继续走既有 `src/renderer/src/terminal/xterm.ts` 主题应用路径；`terminal/theme.ts` 仅同步「应用主题」注释。`src/shared/ipc.ts` 将类型名改为 `AppTheme`，`src/main/store/settings.ts` 沿用原字段、值域与归一化行为。
- 相关规格与 README 同步了「外观 / 应用主题」命名、根主题与 `color-scheme` 契约、持久化与回落；旧测试的分类、字段名及提示虚影墨色断言已同步。
- 未改动的专属表面：会话栏文字/状态点/选中渐变（02）、文件面板与终端工具条（03）、弹框/菜单/补全浮层（04）、终端浅色 ANSI/选区/当前行（05）、启动首帧（06）。

## 实现核心

1. **唯一来源挂在根元素**：`App.tsx:168` 只写 `data-theme`；`styles/tokens.css:21` 是深色基线，`:122` 的 `:root[data-theme='light']` 只覆盖令牌值，并把 `color-scheme` 放在同一层，portal 挂在 body 也自然继承。默认 `:root` 即深色，旧 `styles.css` 的 `:root` 调色板和写死 `color-scheme: dark` 已删除。
2. **完整语义令牌**：`tokens.css` 定义 `--bg-window/rail/files/status/raised/field/inset`、`--ink` 至 `--ink-5`、`--accent*`、`--ok/warn/err/info` 及其 wash/border、`--line/line-strong/control-border*`、`--overlay-*`、`--selected-*`、`--focus-*`、`--scrollbar-*`、`--scrim`、`--shadow-float` 与 `--bg-raised-gradient`。浅色值按规范：画布 `#F7F8FA` 与终端浅底色一致，因此上下文栏、终端宿主与 xterm 画布无分带。
3. **旧层收口**：`styles.css` 改为消费 `--bg-window/--ink/--control-border/--bg-field/--err-wash` 等令牌，不再保留第二套调色板；`base.css`、`ctxbar.css` 内本票相关表面不再有颜色字面量；`--bg-side`、`--bg-center` 等旧别名删除。
4. **深色基线不重画**：深色令牌沿用原值（例如 `--ink-4: #6a7784`、`--control-border: #24282f`、三键悬停/按压的白色透明叠层、关闭危险态的 `#e2837a` / `#c96f68`）；三键只在浅色下由令牌映射到深墨、低透明度墨色叠层、深青绿焦点与深红危险态。
5. **验证接缝**：`tests/e2e/theme.spec.ts` 用真实 Electron 覆盖：默认深色基线；设置切浅色并即时切换/切回；`color-scheme`；三键默认/悬停/按压/`focus-visible`/关闭危险态；写盘重启与新标签；缺失/非法 `theme` 回落；浅色令牌完整、正文/次级文字 ≥4.5:1、控件边界与焦点 ≥3:1、状态色可读，并断言旧调色板变量为空。

## 流程

```mermaid
flowchart LR
  dialog["SettingsDialog.tsx"] --> app["App.tsx"]
  app --> root["html[data-theme]"]
  root --> tokens["styles/tokens.css"]
  tokens --> ctxbar["styles/ctxbar.css"]
  tokens --> base["styles/base.css"]
  tokens --> legacy["styles.css"]
  tokens --> terminalCss["styles/terminal.css"]
  app --> terminalView["TerminalView.tsx（未改）"]
  terminalView --> xterm["xterm.ts（未改）"]
  xterm --> palette["terminal/theme.ts"]
```

```mermaid
flowchart LR
  themeDark["默认 :root 深色令牌"] --> lightOverride["[data-theme='light'] 浅色覆盖"]
  lightOverride --> window["--bg-window #F7F8FA"]
  lightOverride --> ink["--ink / --ink-2 ..."]
  lightOverride --> controls["--accent / --err / --control-border"]
  window --> surfaces["body / ctxbar / terminal-host / xterm 画布"]
  ink --> text["标题 / 路径 / 状态文字"]
  controls --> buttons["窗口三键 / 焦点环 / 红色关闭态"]
```

```mermaid
sequenceDiagram
  participant S as SettingsDialog.tsx
  participant A as App.tsx
  participant M as main/store/settings.ts
  participant C as styles/tokens.css
  S->>A: onChange({ theme: 'light' })
  A->>M: writeSettings(patch)（既有 IPC 时序未改）
  M-->>A: AppSettings { theme: 'light' }
  A->>C: documentElement.dataset.theme = 'light'
  C-->>A: 根令牌与 color-scheme 瞬时切换
```

## 风险与未验证项

- 本票只建立令牌并迁移旧层；02–04 的会话栏选中渐变/状态点、文件面板/工具条、弹框/菜单/补全里仍有硬编码深色叠层。它们的浅色外观未在本票完成，单独合并本票时相关区域会部分跟随令牌但不可视为最终视觉。
- 启动首帧由 06 负责：本票的 `App.tsx` effect 在设置 IPC 返回后生效，保存浅色时首帧仍可能先走默认深色，未在此验证首帧与原生窗口底色。
- 未运行全量 e2e；已运行与改动的标签、主题、令牌、外壳、三键、提示、设置和弹框相关的 34 条 Playwright 用例。1280×800 下用临时脚本（未提交）目检了深/浅工作台：浅色画布、上下文栏、终端宿主与 xterm 无缝；检查范围内三键可辨，02–04 区域仍保留待迁移样式。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm typecheck` | 通过（`tsc --noEmit`，无输出） |
| `pnpm lint` | 通过（`eslint .`） |
| `pnpm test` | 通过：45 test files / 581 tests |
| `pnpm exec playwright test tests/e2e/theme.spec.ts tests/e2e/terminal.spec.ts tests/e2e/settings.spec.ts tests/e2e/settings-nav.spec.ts tests/e2e/ui-size.spec.ts` | 通过：11 passed |
| `pnpm exec playwright test tests/e2e/shell.spec.ts tests/e2e/dialog-shell.spec.ts tests/e2e/rail.spec.ts tests/e2e/hints.spec.ts tests/e2e/errors.spec.ts` | 通过：23 passed |
| 临时 `node .scratch/theme-shot.mjs`（未提交） | 1280×800 深/浅工作台截图生成并目检：浅色 `#F7F8FA` 画布/上下文栏/终端宿主/xterm 无分带；三键浅色可见 |
