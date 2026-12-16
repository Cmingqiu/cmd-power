# SSH 只显示行内提示、虚影与输入行对齐、退格后提示恢复

| 项 | 值 |
|---|---|
| 日期 | 2026-12-16 |
| 规模 | M |
| 改动文件 | `src/renderer/src/App.tsx`、`src/renderer/src/terminal/TerminalView.tsx`、`src/renderer/src/hints/controller.ts`、`src/renderer/src/hints/line-model.ts`、`src/renderer/src/terminal/ghost-overlay.ts`（修改）；`tests/unit/hints-controller.test.ts`、`tests/unit/hints-line-model.test.ts`、`tests/e2e/hints.spec.ts`（修改）；`openspec/changes/ssh-inline-hint/*`（新增计划产物） |
| 验证 | 已通过：`pnpm test`（43 files / 529 tests）、`pnpm typecheck`、`pnpm lint`、`pnpm test:e2e`（52 passed / 4 skipped，exit 0，含默认 WebGL 用例）、`openspec validate ssh-inline-hint`；未覆盖：真实 Linux 目标的退格回显、终端底部折行的回显降级路径、macOS/Linux |

## 改了什么

- SSH 会话不再展开候选浮层：多候选时也只在输入行显示排序最前、可前缀延伸候选的剩余文本；方向键与多候选 Tab 透传给远端，唯一候选的接受规则不变。本地终端的浮层行为保持不变。
- 行内虚影的行高改为 xterm 实测单元格高度（此前是 `字号 × lineHeight` 的无单位行高，导致文字在单元格内上浮）；颜色与透明度未改。
- 已对齐时按 Backspace 或 Delete 不再把回显模型打成未知态：退格本地删掉行尾一个码点，后续继续输入会重新计算提示，无需回车；存在未回显字符、等待回车或已在未知态时仍按原规则降级。

## 影响面

- 直接调用方：`src/renderer/src/App.tsx:500` 给 `TerminalView` 传 `kind={tab.kind}`；`src/renderer/src/terminal/TerminalView.tsx:108` 把 `kind === 'ssh'` 映射为 `inlineOnly` 并传给 `HintsController`（`:109`），`:122` 的浮层展开条件改为 `!inlineOnly && display.candidateCount > 1`；`createGhostOverlay` 在 `TerminalView.tsx:118` 创建。
- 间接影响：`src/renderer/src/hints/controller.ts:277` 的 `listOpen` 在 `inlineOnly` 下恒为 `false`，因此 `decide-key.ts` 的方向键/Tab 判定自动走既有透传分支（`decide-key.ts` 未改）；`CompletionPopover` 未改，SSH 下因 `open=false` 不渲染。
- 未确认的调用方：`grep -rn "HintsController" src tests` 只命中 `controller.ts`、`TerminalView.tsx` 与单测；`grep -rn "TerminalView" src` 只命中 `App.tsx` 与 `useSessionRuntime.ts` 的 `TerminalHandle` 类型引用（未改）。

## 实现核心

1. **SSH 行内策略放在控制器，而不是只隐藏浮层。** `HintsControllerOptions.inlineOnly`（`controller.ts:52`）默认 `false`；`candidates()` 在 `inlineOnly` 下返回空（`:115`），`listOpen` 恒为 `false`（`:277-278`）。多候选时 `computeDisplay()`（`:471`）调用 `bestPresentableGhost()`（`:485`），跳过重写型路径候选，取第一条可前缀延伸候选的剩余文本；本地模式仍返回 `ghostText: null`。这样按键透传与虚影文本来自同一套状态，TerminalView 只决定是否让浮层展开。
2. **虚影对齐用单元格高度做行高。** 根因是 xterm 的单元格高度按字体包围盒 × `lineHeight` 计算，而覆盖层此前把 `line-height` 设成无单位倍数，行框比单元格矮、文字偏上。`ghost-overlay.ts:105` 在量到 `cell.height` 后写入 `${cell.height}px`；`terminal.css` 的 `color: var(--text-dim)`、`opacity: 0.85` 未动。
3. **退格/删除只做「已对齐」下的本地乐观编辑。** `line-model.ts:104` 的 `erase` 仅在 `editing`、`!submitted`、`pending === ''` 时删除行尾一个 Unicode 码点，否则进入/保持 `unknown`；这保证行模型仍只包含已回显字符（历史入库隐私不变量不变）。`controller.ts:161` 把 `\x1b[3~`（Delete）视为行尾无操作，`:187` 把 `\x7f`/`\x08` 映射为 `erase`；远端对 DEL 的 `\b \b` 等擦除回显在 `pending === ''` 时按既有噪声忽略，不解析 shell 相关的擦除序列。

## 流程

```mermaid
flowchart LR
  App["App.tsx:500 传 kind"] --> TV["TerminalView.tsx:108 inlineOnly"]
  TV --> HC["hints/controller.ts 状态与候选"]
  Key["键盘输入 / 退格 / Delete"] --> TV
  TV --> HC
  HC --> LM["hints/line-model.ts 回显对齐 / erase"]
  LM --> Display["HintDisplay"]
  Display --> GO["terminal/ghost-overlay.ts 行高=单元格高度"]
  Display -->|"!inlineOnly 且多候选"| POP["CompletionPopover.tsx（未改）"]
  HC -.->|"listOpen=false 透传"| DEC["hints/decide-key.ts（未改）"]
```

## 风险与未验证项

- **未回显字符期间按退格、方向键/Ctrl 键、Tab 补全改写等仍会进入未知态到回车**（design 的 Non-Goal）。本次只覆盖「提示可见 → 退格/Delete → 继续输入」的恢复路径。
- **乐观删除假设远端行尾对 DEL 的语义就是删最后一个字符。** 已对齐状态下按退格后远端若执行了别的编辑动作，本地行模型可能滞后于远端；下一次控制键/回车才会重新对齐，不会影响远端实际输入。
- **终端底部折行时的回显失配是既有边界。** 本地 cmd 的浮层几何 e2e 在底部输入长前缀时触发过该问题（ConPTY 在折行处插入控制序列，回显对不上 → 提示降级），因此该用例改用能放进一行的短前缀；本轮没有改回显对齐模型来处理折行。
- **真实 Linux 目标未跑。** `real-target` 类用例被跳过（未配置真实目标）；zsh/fish/PowerShell 的退格回显差异未逐一验证，单测用事件模型覆盖。
- **对齐验证是几何断言，不是像素比对。** e2e 断言虚影顶边/行框高度/行高/中心线与单元格一致，并断言计算颜色与透明度；没有做截图 diff。
- **`pnpm test` 的 stderr 噪声**：node-pty 的 `conpty_console_list_agent.js` 输出 `AttachConsole failed`，但退出码为 0、43 files / 529 tests 全部通过，未定位是否为本环境既有现象。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm test` | 43 files / 529 tests passed（exit 0；含新增 `hints-controller` 4 个 inlineOnly 用例 + 2 个退格/Delete 用例、`hints-line-model` 6 个 erase 用例） |
| `pnpm typecheck` | `tsc --noEmit` exit 0 |
| `pnpm lint` | `eslint .` exit 0 |
| `pnpm test:e2e` | 52 passed / 4 skipped，exit 0；包含 SSH 无浮层与 Tab 透传、SSH 退格恢复、本地终端浮层迁移、虚影几何断言、默认 WebGL 对齐用例 |
| `openspec validate ssh-inline-hint` | Change is valid |
