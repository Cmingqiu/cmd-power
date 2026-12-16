## 1. 测试先行：行内提示策略与按键

- [x] 1.1 在 `tests/unit/hints-controller.test.ts` 增加 `inlineOnly` 用例：多候选时 `ghostText` 为排序最前可前缀延伸候选的剩余文本且 `candidateCount` 仍为候选总数；仅重写型候选时 `ghostText` 为 `null`；多候选下方向键与 Tab 透传、唯一候选 Tab 仍接受。
- [x] 1.2 运行 `tests/unit/hints-controller.test.ts`，确认新增用例在实现前失败（红）。

## 2. SSH 行内提示（inlineOnly）

- [x] 2.1 在 `HintsControllerOptions` 增加 `inlineOnly`（默认 `false`）；`listOpen` 在 `inlineOnly` 下恒为 `false`，`candidates()` 返回空数组。
- [x] 2.2 修改 `computeDisplay()`：`inlineOnly` 且多候选时取第一条非重写型、可前缀延伸的候选生成 `ghostText`；本地模式保持多候选 `ghostText = null`。
- [x] 2.3 `TerminalView` 增加 `kind: TabKind` prop，`App.tsx` 传入 `tab.kind`；控制器构造时绑定 `inlineOnly = kind === 'ssh'`，`onDisplay` 的展开条件改为 `!inlineOnly && display.candidateCount > 1`，确保 SSH 不渲染 `CompletionPopover`。
- [x] 2.4 重跑控制器与按键相关单测，确认新增用例转绿且本地浮层旧用例不变。

## 3. 退格/删除后的提示恢复

- [x] 3.1 在 `tests/unit/hints-line-model.test.ts` 增加 `erase` 用例：已对齐行尾删除一个 Unicode 码点；空行不变；`pending` 非空、`submitted` 或未知态时降级/保持未知态；回车能提交退格后的行。
- [x] 3.2 在 `tests/unit/hints-controller.test.ts` 增加交互用例：SSH 显示虚影后按退格，行模型与虚影更新；继续输入后虚影按新输入显示；Delete 键不使提示消失。
- [x] 3.3 实现 `line-model.ts` 的 `{ t: 'erase' }` 事件，并在 `controller.ts` 的 `input()` 中把 `\x7f`/`\x08` 映射为 `erase`、`\x1b[3~` 视为行模型无操作，其余控制字节保持 `control`。
- [x] 3.4 重跑 `line-model` 与 `controller` 单测，确认新增用例转绿且既有回显/隐私用例不变。

## 4. 虚影垂直对齐

- [x] 4.1 在 `tests/e2e/hints.spec.ts` 增加虚影几何断言：虚影顶边与光标输入行顶边一致、计算行高等于 xterm 单元格高度，且计算颜色与透明度与现有样式一致。
- [x] 4.2 修改 `ghost-overlay.ts` 的 `render()`，把虚影元素 `line-height` 设为实测 `cell.height` 的像素值；不改 `.hint-ghost` 的颜色、透明度与主题令牌。
- [x] 4.3 运行几何断言，确认对齐通过且颜色/透明度断言保持不变。

## 5. e2e 适配与端到端验证

- [x] 5.1 调整 `tests/e2e/hints.spec.ts`：依赖候选浮层的用例改在本地终端标签执行；SSH 用例改为断言不出现 `[data-testid="completion-popover"]`、显示行内虚影、方向键与 Tab 透传，并保留唯一候选接受与 Esc/Enter 语义验证。
- [x] 5.2 新增 SSH e2e 用例：建立历史 `docker ps`，输入 `doc` 断言虚影 `ker ps`，按退格断言虚影 `cker ps`，继续输入 `c` 断言虚影 `ker ps`，全程不按回车且远端回显行正确。
- [x] 5.3 运行 `pnpm test`、`pnpm typecheck`、`pnpm lint`、`pnpm test:e2e` 全部通过；在 `NO_WEBGL=1` 与默认 WebGL 下核对虚影对齐。

## 6. 收尾

- [x] 6.1 勾选 `tasks.md` 并通过 `openspec validate ssh-inline-hint`。
- [x] 6.2 按仓库约定生成本次改动的 `change-doc` 文档，记录验证证据。
