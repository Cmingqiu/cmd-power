# 远程终端 Ctrl+V 粘贴内容重复一次

| 项 | 值 |
|---|---|
| 日期 | 2026-12-09 |
| 规模 | S（单点逻辑修复 + e2e 断言） |
| 改动文件 | `src/renderer/src/terminal/TerminalView.tsx`（修改）、`tests/e2e/terminal.spec.ts`（修改） |
| 验证 | 已通过：`pnpm typecheck`、`pnpm exec eslint src tests`、`pnpm test`、`pnpm exec electron-vite build`、`pnpm exec playwright test tests/e2e/terminal.spec.ts`；未覆盖：真实人类在打包版里手按 Ctrl+V 的手测、Ctrl+Shift+V/右键粘贴通路 |

## 改了什么

一次 Ctrl+V 只向远端发一遍剪贴板内容。原先发两遍：浏览器原生 `paste` 事件由 xterm 自己转成一次 `onData` 输入，自定义 Ctrl+V 处理器又从主进程剪贴板读一遍再发一次。

## 影响面

- 直接调用方：`src/renderer/src/terminal/TerminalView.tsx:105` 的 `attachCustomKeyEventHandler` 回调；Ctrl+V 分支 `TerminalView.tsx:124-131`，新增 `event.preventDefault()`（`:126`）。
- 间接影响：无。`onData` 通路、Ctrl+C 双义、Ctrl+Shift+V 走原生通路的既有行为都未改。
- 未确认的调用方：`grep -n "attachCustomKeyEventHandler" src` 只有 `TerminalView.tsx:105` 一处。
- 测试侧新增：`tests/e2e/terminal.spec.ts:28`（`recordInputs` 记录发往端口的 input）、`:46`（`countInBuffer` 数可见重复）、`:158-161`（断言粘贴只发一条、缓冲区只出现一次）。

## 风险与未验证项

- 剪贴板改走主进程桥（`api.clipboard.read()`）后，若该桥读取失败，Ctrl+V 不再退化为「浏览器原生粘贴仍能粘一次」——修复前失败路径会由原生通路兜底，现在会完全粘不出来。未构造该失败场景验证。
- Ctrl+Shift+V、右键菜单粘贴不走这段自定义处理器，仍由 xterm 原生通路发送一遍，但不套用「粘贴换行策略」——与改动前一致，未在本轮处理。
- 未在打包版（`pnpm build` 产物）里手按 Ctrl+V 验证，只在 `electron-vite build` 的产物上跑 e2e。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm typecheck` | 通过（无输出） |
| `pnpm exec eslint src tests` | 通过（exit 0） |
| `pnpm test` | 通过（30 files / 297 tests） |
| `pnpm exec electron-vite build` | 通过 |
| `pnpm exec playwright test tests/e2e/terminal.spec.ts` | 通过（2 passed），含新增断言：input 只有 1 条、缓冲区里 `paste-from-clipboard` 只出现 1 次 |
| 反向验证（临时删掉 `event.preventDefault()` 重新构建后跑同一条用例） | 失败：`Received array: ["paste-from-clipboard","paste-from-clipboard"]`；恢复该行后通过，证明断言能抓到本 bug |
| `pnpm exec playwright test`（全量） | 19 passed / 5 skipped / 1 failed：`panel-resize.spec.ts` 一条用例对窗口/顺序敏感，单独重跑 2 passed；与本次终端输入路径无关 |

诊断依据（探针已删）：同一次 Ctrl+V 在渲染层观测到 1 次原生 `paste` 事件 + 2 条携带剪贴板内容的 `input` 消息；普通键入 `x` 只有 1 条 input，排除「订阅两遍」「会话层写两遍」。修复后 `paste` 事件为 0 条、input 1 条，合成 `paste` 事件仍走 xterm 原生通路发 1 条，说明其他粘贴入口未被破坏。
