# SSH 终端与本地共用候选浮层

| 项 | 值 |
|---|---|
| 日期 | 2026-12-22 |
| 规模 | M |
| 改动文件 | `src/renderer/src/hints/controller.ts`、`src/renderer/src/terminal/TerminalView.tsx`（修改）；`tests/unit/hints-controller.test.ts`、`tests/e2e/hints.spec.ts`、`tests/e2e/ssh-terminal-hint-persistence.spec.ts`（修改）；`openspec/specs/completion-popover/spec.md`、`openspec/specs/input-hints/spec.md`、`README.md`、`GLOSSARY.md`（修改） |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`pnpm test`（45 个文件 / 590 条）、`openspec validate --specs --no-interactive`（10 个规范）、两份提示端到端（10 条）与 `pnpm test:e2e`（102 passed / 4 skipped）；人工检查了 1280×800 深色 SSH 浮层截图。未覆盖：真实 Linux 目标、静默安装、macOS/Linux 与真实 bash/zsh/fish 差异 |

## 改了什么

SSH 终端在提示可见且存在多个候选时，改为展开与本地终端相同的候选浮层并隐藏行内虚影：↑↓ 在本地循环移动高亮，Tab／配置的接受键接受当前高亮项，Esc 关闭当前行提示，Enter 原样发送回车，鼠标点击接受并把焦点还给终端。浮层展开时方向键与接受键不再漏给远端 shell；按 Esc 关闭当前行提示后，方向键与 Tab 才按既有规则交还远端。

SSH 的行确认、乐观预测、回显不符/超时、密码与关闭回显、全屏程序、光标位置、未确认内容不入历史等边界保持不变。接受候选只把所需文本字节发给远端，仍由远端回显确认。同步改写 `completion-popover`、`input-hints` 两份现行规范、README 与术语表，撤销原先“SSH 必须只显示行内虚影”的约束。

## 影响面

- 直接调用方：`src/renderer/src/terminal/TerminalView.tsx:120` 把 `kind === 'ssh'` 映射为控制器的 `sshSession`（`:127`）；`:187-202` 的 `onDisplay` 改为只按 `candidateCount > 1` 决定是否展开浮层（`:189`）；点击路径仍由 `pickCompletion`（`:406`）调用 `controller.acceptCandidate` 后聚焦终端。
- 控制器：`candidates()`（`src/renderer/src/hints/controller.ts:159`）不再因 SSH 返回空；`listOpen`（`:423`）不再排除 SSH；`computeDisplay()`（`:656`）在多候选时对两种会话都隐藏虚影。`keydown()`（`:327`）继续复用既有键位决策；`acceptEntry()`（`:470`）按会话走原有发送与预测分支，SSH 仍经 `transitionSsh()`（`:533`）等待回显。
- 未改但被复用：`CompletionPopover.tsx` 的渲染、位置测量、主题与尺寸规则；`decide-key.ts:67` 的 `decideKeyAction()`；`line-model.ts` 的 SSH 行状态与确认边界。
- 命名收敛：控制器选项与终端局部变量由失真的 `inlineOnly` 改为 `sshSession`。已检索 `src/`、`tests/`，没有剩余 `inlineOnly` 引用；`HintsController` 的源码调用方只有 `TerminalView.tsx`（其余命中为单测）。
- 已有 SSH 交互取舍：浮层展开期间远端 shell 的 Tab 补全与 ↑↓ 历史让路；Esc 关闭当前行后会恢复透传。未改主进程、IPC、持久化格式或设置结构。

## 实现核心

1. **去掉展示层的会话分叉，不去掉 SSH 的确认模型。** SSH 是否可见、虚拟行是否可信仍由 `sshSession` 选中的 `sshCanShowHints` 与 `HintsController` 的预测/超时/修订号流程裁决；但一旦提示可见且候选多于一个，`candidates()`、`listOpen` 与 `computeDisplay()` 就和本地使用同一份 `entries`。这使浮层内容、高亮与按键决策天然同源，避免另写一套 SSH 列表逻辑。
2. **键位复用既有决策与 SSH 发送路径。** `listOpen` 对 SSH 多候选为真后，`decideKeyAction()` 会把 ↑↓、Tab、Esc、Enter 交给既有消费分支；`acceptEntry()` 对 SSH 仍只发送候选剩余文本（重写型路径仍按退格 + 插入文本发送），并更新乐观预测行，等待远端回显确认。`suppress()` 只抑制当前行，因此 Esc 之后方向键与 Tab 自动重新透传，远端 Tab 改写输入行后由原有快照恢复流程重新计算提示。
3. **可见性判断收敛到一处。** 审查后把 `isVisible()` 与 `recompute()` 重复的 enabled / alternate / 行确认 / 抑制行判断收敛为 `canDisplay(line)`（`controller.ts:431`），本地与 SSH 仍各自选择原来的确认条件。`TerminalView` 只把浮层展开交给候选数量控制，虚影是否隐藏由 `computeDisplay()` 的同一份状态决定。

## 流程

```mermaid
flowchart LR
  TV["TerminalView.tsx onDisplay（改）"] --> HC["HintsController candidates / listOpen / computeDisplay（改）"]
  HC --> POP["CompletionPopover.tsx［未改］<br/>共用渲染、定位与样式"]
  KEY["TerminalView.tsx 键盘接线［未改］"] --> KD["HintsController.keydown / decideKeyAction［未改］"]
  KD --> ACC["HintsController.acceptEntry［未改］<br/>SSH 发送所需字节，远端回显确认"]
  KD --> NAV["HintsController moveSelection / suppress［未改］<br/>导航或 Esc 后交还远端"]
```

## 风险与未验证项

- 浮层展开时抢占远端 shell 的 ↑↓ 和接受键是本次确认的行为变化；需要远端自身补全或历史时先按 Esc，README 与 `completion-popover` 规范都已写明。浮层不会自动区分“只想给远端 Tab”的用户意图。
- 验证使用 Windows 11 上的受控 SSH shell 与 Electron 端到端夹具，不是真实 Linux bash/zsh/fish：真实 Linux 目标 3 条与静默安装 1 条被 skip，macOS/Linux 未构建。宽字符、折行等既有退化边界仍沿用原有策略，未新增实测。
- 开发过程中首轮全量端到端曾出现 3 条既有提示时序/浅色悬停偶发失败（`hints.spec.ts:412`、`hints.spec.ts:454`、`theme-overlays.spec.ts:231`），单独重跑均通过；最终提交 `bf993e7` 重新跑全量为 102 passed / 4 skipped / exit 0。本次没有修复这些既有时序偶发。
- 截图是 1280×800 深色主题下的真实 SSH 会话人工检查，不是像素快照对比；浅色浮层复用既有 `theme-consistency.spec.ts` 与 `theme-overlays.spec.ts` 的覆盖。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm exec vitest run tests/unit/hints-controller.test.ts`（实现前） | 失败：8 failed / 56 passed；红灯覆盖 SSH 多候选可见性、按键拥有、接受与恢复 |
| `pnpm exec vitest run tests/unit/hints-controller.test.ts`（最终） | 65 passed |
| `pnpm typecheck` | `tsc --noEmit` exit 0 |
| `pnpm lint` | `eslint .` exit 0 |
| `pnpm test` | 45 个测试文件 / 590 条通过；`node-pty` 的 `AttachConsole failed` stderr 为既有环境噪声 |
| `openspec validate --specs --no-interactive` | 10 passed / 0 failed（有既有的长需求文本 warning） |
| `pnpm exec electron-vite build && pnpm exec playwright test tests/e2e/hints.spec.ts tests/e2e/ssh-terminal-hint-persistence.spec.ts` | 10 passed（最终提交 `bf993e7` 上复跑） |
| `pnpm test:e2e` | 102 passed / 4 skipped / exit 0（最终提交 `bf993e7`；skip 为 3 条真实 Linux 目标 + 1 条静默安装） |
| 人工界面检查 | 1280×800 深色 SSH 会话输入 `git c`：打开共用浮层，显示候选、来源、命中高亮、选中态与底部键位图例，不遮挡输入行 |
