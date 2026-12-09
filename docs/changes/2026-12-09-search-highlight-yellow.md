# 搜索高亮改为黄色

| 项 | 值 |
|---|---|
| 日期 | 2026-12-09 |
| 规模 | S |
| 改动文件 | `src/renderer/src/terminal/xterm.ts`（修改）、`tests/e2e/settings.spec.ts`（修改） |
| 验证 | 已通过：`pnpm typecheck`、`pnpm exec eslint src tests`、`pnpm test`、`pnpm exec electron-vite build`、`pnpm exec playwright test tests/e2e/settings.spec.ts`；手测截图（暗/亮各一张）。未覆盖：WebGL 渲染器下的像素断言、命中后滚动到可见位置的手测 |

## 改了什么

搜索期间（搜索面板打开且查询非空）当前命中改为黄底 `#ffd400` + 深色字 `#111318`；清空查询或关闭面板时恢复原选区色（暗 `#2a3a52` / 亮 `#cfe0ff`）并把命中处的选中一并清掉。搜索面板关闭时用鼠标圈选仍是蓝色。

## 影响面

- 直接调用方：`src/renderer/src/terminal/TerminalView.tsx:266`（关闭搜索）、`:275`（上一处/下一处）、`:292`（清空查询）、`:296`（输入即搜）、`:329`（Esc 关闭）——签名未变，行为差异只在于 `clearSearch()` 现在会恢复主题并清掉选中。
- 间接影响：无。设置热生效路径 `TerminalView.tsx:188` → `bundle.applySettings` 改为按「是否搜索中」重取主题，搜索期间改主题/字号不会把黄色冲掉。
- 未确认的调用方：`grep -n "searchNext\|searchPrevious\|clearSearch\|createTerminal(" src`，除上述文件外无其他调用。

## 风险与未验证项

- 搜索期间手动圈选复制也会是黄底深字（产品口径：黄色 = 搜索期选区色），关闭搜索即恢复。
- 手测截图用 `CMDPOWER_NO_WEBGL=1`（DOM 渲染器，同 e2e）；WebGL 渲染器未做像素断言——两者都从同一份终端主题取选区色，但未实测。
- 「命中后滚动到可见位置」是 addon 既有行为，本次未单独手测。
- 搜索命中数超过 addon 默认上限时无提示（本轮不做计数，见 `GLOSSARY.md` 与规格）。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm typecheck` | 通过（无输出） |
| `pnpm exec eslint src tests` | 通过（exit 0；`eslint .` 仍会报 `.scratch/probe-*.cjs`，属既有的临时脚本，不入库） |
| `pnpm test` | 通过（30 files / 297 tests） |
| `pnpm exec electron-vite build` | 通过 |
| `pnpm exec playwright test tests/e2e/settings.spec.ts` | 通过（1 passed）；新增断言：只开面板不变色 → 查询期主题为 `#ffd400` + `#111318` → 清空后恢复且 `hasSelection()` 为 false |

手测截图（`shot-*.png` 不入库，留在工作区）：`shot-search-highlight-dark-term.png`、`shot-search-highlight-light-term.png`——搜索保持打开时切到浅色主题，黄色仍在，用于覆盖「设置热生效不冲掉搜索期主题」这条风险。
