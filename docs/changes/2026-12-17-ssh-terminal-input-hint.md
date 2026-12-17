# SSH 终端编辑全程持续候选提示

| 项 | 值 |
|---|---|
| 日期 | 2026-12-17 |
| 规模 | N（新增两个纯逻辑模块、跨渲染层与测试夹具 10+ 文件、增加异步快照校验） |
| 改动文件 | 修改：`src/renderer/src/hints/line-model.ts`、`src/renderer/src/hints/controller.ts`、`src/renderer/src/terminal/TerminalView.tsx`、`tests/fixtures/ssh-server.ts`、`tests/unit/hints-controller.test.ts`、`README.md`、`docs/acceptance-checklist.md`；新增：`src/renderer/src/hints/terminal-line.ts`、`src/renderer/src/terminal/terminal-frame.ts`、`tests/unit/hints-ssh-line-model.test.ts`、`tests/unit/hints-terminal-line.test.ts`、`tests/e2e/ssh-terminal-hint-persistence.spec.ts`、`openspec/changes/ssh-terminal-input-hint/` |
| 验证 | 通过：`pnpm typecheck`、`pnpm lint`、`pnpm test`（45 文件 / 572 测试）、提示相关 Playwright（10 测试）、`openspec validate --strict`；未覆盖见文末 |

## 改了什么

SSH 终端在已确认的输入行上继续键入、退格或 Delete 时，候选按本地预测立即更新，不再等远端逐字回显而消失；回显不符、超时或处于不可信状态仍静默隐藏。光标移动、历史翻动、行编辑快捷键或远端 Tab 补全改写输入行后，SSH 从 xterm 当前 normal buffer 的当前逻辑行恢复输入；光标回到行尾且行可确认时自动恢复最佳行内虚影，不展开浮层。新行在首次回显前、回显关闭/密码/全屏程序下不提示，预测文本与屏幕恢复行不写入历史。

## 影响面

- 直接调用方：`src/renderer/src/terminal/TerminalView.tsx:121` 构造 `HintsController`（继续传 `inlineOnly`）；`:206` 的 `sendUserInput` 在 SSH 控制键前捕获提示符锚点；`:359` 的 `term.write` 解析回调调用 `afterParsedRef` 安排快照。
- 直接下游：`src/renderer/src/hints/controller.ts:330` 把真实 `cursorAtEnd` 传给原有 `decide-key.ts`（该文件未改）；`onDisplay` 仍交回原有 `ghost-overlay.ts`（该文件未改）。
- 间接影响：只新增 SSH 路径；本地终端继续走原有 `reduceEcho`/`canShowHints` 与浮层，`setEnabled(false)` 等本地计时语义保持原样。`tests/fixtures/ssh-server.ts` 的 `shell` 选项只在显式传入时接管，默认 shell 行为不变。
- 未确认的调用方：无。`HintsController` 的生产调用方仅在渲染终端接线中检索到 `TerminalView.tsx` 一处。

## 实现核心

1. **预测与确认分开**（`src/renderer/src/hints/line-model.ts:156` 的 `SshLineState`）。`confirmedLine` 只由回显确认/有效屏幕快照推进，`predictedLine` 只用于即时显示；只有已可信且光标在行尾时才预测（`sshSend` `:217`、`sshCanShowHints` `:207`）。回显匹配逐字推进，失配/额外插入/超时转入 `unknown`（`sshOutput` `:238`）；退格也预测更新并触发屏幕校验（`sshErase` `:281`）。回车仅在历史轨道确认完整时提交（`sshEnter` `:310`），屏幕恢复行在 `sshSnapshot` `:321` 标记为 `historyEligible: false`，不直接入库。
2. **用 xterm normal buffer 做远端编辑后的恢复依据**（`src/renderer/src/hints/terminal-line.ts`）。`captureInputAnchor` `:109` 从对齐行反推「提示符结束、输入开始」偏移与前缀；`readInputLine` `:128` 沿 `isWrapped` 跨行、按单元格宽度取文本并算真实 `cursorAtEnd`，提示符前缀/边界不符即返回 `null`。适配器 `readTerminalLineFrame`（`src/renderer/src/terminal/terminal-frame.ts:13`）只读 `term.buffer.active` 的 normal 当前逻辑行并转成普通单元格帧，`hints/` 仍可脱离 DOM 单测。
3. **异步快照静默合并并防过期覆盖**（`TerminalView.tsx:144-185`）。仅在需要屏幕校验或恢复时，在 xterm 解析完远端输出后以 `requestAnimationFrame` 合并，再等 40ms 静默窗口取样（`SNAPSHOT_QUIET_MS` `:45`）；每次本地输入递增 `terminalRevision`（`controller.ts:122`），快照在调度时绑定该号，本地新输入/回车会取消旧调度并在 `takeTerminalSnapshot` 再次校验，旧快照不会覆盖新输入。光标位于行中间时保存行但隐藏提示，回到行尾再次快照后显示；全屏 / alternate、设置关闭、Esc 抑制和无法确认时均不预测。

## 流程

### 架构落点（只画本次改动路径）

```mermaid
flowchart TB
  TV["TerminalView.tsx"]:::changed
  HC["HintsController"]:::changed
  LM["line-model.ts (SshLineState)"]:::changed
  TF["terminal-frame.ts"]:::changed
  TL["terminal-line.ts"]:::changed
  DK["decide-key.ts [未改]"]:::unchanged
  GO["ghost-overlay.ts [未改]"]:::unchanged

  TV -->|"new HintsController / input / sync"| HC
  TV -->|"解析后读取 normal buffer"| TF
  TF -->|"TerminalLineFrame"| TL
  TL -->|"锚点/恢复行"| HC
  HC -->|"reduceSshLine / sshCanShowHints"| LM
  HC -.->|"真实 cursorAtEnd"| DK
  HC -.->|"onDisplay 虚影文本"| GO

  classDef changed fill:#dbeafe,stroke:#2563eb
  classDef unchanged fill:#f3f4f6,stroke:#6b7280,stroke-dasharray:4 3
```

### 输入与恢复流程

```mermaid
flowchart LR
  A["TerminalView.sendUserInput"] --> B["HintsController.inputSsh"]
  B --> C["reduceSshLine"]
  C -->|"可信行 + 可打印/退格"| D["预测行立即更新 → recompute"]
  C -->|"控制键/行中间"| E["resyncing → 隐藏候选"]
  A -->|"原样发字节（既有路径）"| R["远端 SSH shell"]
  R -->|"输出已解析"| F["afterTerminalParsed"]
  F -->|"needsTerminalSnapshot"| G["readTerminalLineFrame → readInputLine"]
  G -->|"有效行 / null"| H["syncTerminalSnapshot"]
  H --> C
  C -->|"快照可信且光标在行尾"| I["editing → 重算最佳虚影"]
  C -->|"回显不符 / 超时 / 快照不符"| J["unknown 或保持隐藏"]
```

### 控制键后的异步时序

```mermaid
sequenceDiagram
  participant TV as TerminalView.tsx
  participant HC as HintsController
  participant LM as reduceSshLine
  participant P as terminal-frame.ts / terminal-line.ts

  TV->>HC: input(data) → inputSsh
  HC->>LM: control → resyncing
  HC-->>TV: onDisplay 隐藏候选
  TV->>TV: sendInput 原样发往远端
  Note over TV: 解析远端重绘并等 40ms 静默
  TV->>P: readTerminalLineFrame → readInputLine
  P-->>TV: 当前行 + cursorAtEnd 或 null
  TV->>HC: syncTerminalSnapshot(snapshot, revision)
  HC->>LM: snapshot → editing/trusted 或保持 resyncing
  HC-->>TV: 条件满足时 recompute 并恢复虚影
```

## 风险与未验证项

- [提示符/逻辑行边界无法确认或动态变化] → `readInputLine` 严格校验提示符前缀、折行连续性和光标位置，不匹配就隐藏；等待下一次正常回显或有效快照。
- [分段输出时读到半行] → `requestAnimationFrame` + 40ms 输出静默窗口、快照调度时绑定修订号、新输入取消旧调度并在取样前复核修订号。
- [乐观预测显示未确认文本] → 仅从已可信行预测，新行首次非空回显前不预测；回显不符/超时清空状态；历史提交仍只接收确认轨道；屏幕恢复行不直接入库。
- [全屏/回显关闭/密码泄露] → `TerminalView.setAlternate`、`controller.setAlternate`、`enabled` 保护与 `sshSnapshot` 的校验共同拦截；e2e 覆盖 `stty -echo`、alternate 和未回显仍不入库。
- [宽字符/emoji/折行几何误差] → 单元测试覆盖 `isWrapped`、CJK/emoji、真实空格/填充与行中间光标；真实 Linux shell 的复杂提示符、右侧提示符、终端折行未在真实主机手工验证，推入该分支时会安全隐藏。
- [历史记录范围缩小] → 经屏幕恢复而非逐字回显确认的行只显示不直接入库；这是为不记录未回显内容作出的明确取舍。
- 平台/范围：本次只在 Windows 11 上用进程内 SSH 夹具与 Electron 验证；未在真实 Linux bash/zsh/fish 主机验证。`pnpm test` 的 stderr 有 node-pty `AttachConsole failed` 已知子进程噪声，退出码为 0、572 测试全部通过。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm typecheck` | 退出码 0 |
| `pnpm lint` | 退出码 0，无输出 |
| `pnpm test` | 退出码 0：45 个测试文件、572 个测试通过（含新增 SSH 行模型 16、探针 12、控制器回归用例） |
| `pnpm exec electron-vite build` | 退出码 0，main/preload/renderer 均构建成功 |
| `pnpm exec playwright test tests/e2e/hints.spec.ts tests/e2e/ssh-terminal-hint-persistence.spec.ts` | 退出码 0：10 个测试通过（原有 7 个提示 e2e + 新增 3 个 SSH 持久提示 e2e） |
| `openspec validate ssh-terminal-input-hint --strict --json` | 退出码 0，valid: true |
