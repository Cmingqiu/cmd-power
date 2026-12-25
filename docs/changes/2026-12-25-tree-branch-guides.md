# 文件树横向指引：把非顶层条目接到父级引导线

> 后续按视觉反馈改为：目录行不画横线，最后一项用 `4px` 圆角 `└` 收尾。最终行为以[圆角收尾](2026-12-25-tree-guide-elbows.md)为准；本文保留“所有非顶层条目使用同一种直线横线”的阶段记录。

| 项 | 值 |
|---|---|
| 日期 | 2026-12-25 |
| 规模 | M（跨 3 个源码/样式文件、2 个测试文件与术语/文档；无新依赖、无新分层） |
| 改动文件 | 修改：`src/renderer/src/files/tree-guides.ts`、`src/renderer/src/files/TreeView.tsx`、`src/renderer/src/styles/files.css`、`tests/unit/tree-guides.test.ts`、`tests/e2e/tree-guides.spec.ts`、`GLOSSARY.md`、`docs/changes/2026-12-25-tree-indent-guides.md`（补指向本文的更正说明）；新增：`docs/changes/2026-12-25-tree-branch-guides.md`、`.birdview/activity-tree-branch-guides.jsonl`、`.birdview/activity-tree-branch-guides.html` |
| 验证 | 本轮只跑受影响范围：新增横向指引 6 条单测先红后绿（全套单测 60 files / 732 tests）、`pnpm typecheck`、`pnpm lint`、`tests/e2e/tree-guides.spec.ts` 先 3 failed 后 3 passed、相关 `ui-size` / `theme-files-tools` / `files-local` 共 6 passed、三张实际面板截图与一张选中行像素采样。未重跑全量 E2E；未覆盖：真实 Linux 目标 3 例与静默安装 1 例（既有跳过） |

## 改了什么

按用户对 Q12/Q13/Q14 的更正，文件树的**每个 `depth ≥ 1` 条目（目录、普通文件、符号链接等）**都新增一条横向指引：从直接父目录对应的缩进引导线列出发，水平向右画到该行条目图标左缘前 `4px`，停在行垂直中心。它与竖向引导线同宽 `1px`、共用深浅主题令牌 `--tree-guide`，位于行悬停/选中底色之上、箭头与图标之下。

顶层条目没有父级竖线，不画横向指引；目录与文件同一种直线，不区分是否为最后一项，不做圆角 `└` 收尾，也不改变原有竖向引导线的起止范围。目录行上的横线会经过自身展开箭头下方，箭头仍显示在上层。

## 影响面

- 几何计算：`src/renderer/src/files/tree-guides.ts:43-53` 新增 `treeBranchForRow(depth, uiSize)`，返回 `undefined`（顶层）或 `{ left, top, width }`。`left` 复用 `columnLeft(depth - 1, uiSize)`，与直接父目录的竖线列完全一致；`top` 为 `rowHeight / 2`；`width` 由行缩进、箭头槽、`ROW_GAP = 6` 与 `ICON_CLEARANCE = 4` 算出。竖向 `treeGuidesForRow` 只提取了共用的 `columnLeft`，位置与顶部数值保持不变。
- 行渲染：`src/renderer/src/files/TreeView.tsx:145` 为每行计算横向指引；`:184` 给原竖向线补 `file-row__guide--vertical` 类；`:190-196` 在存在时额外渲染一个 `aria-hidden` 的 `.file-row__guide--horizontal` span，可占 1 个新 DOM 节点/非顶层行，绝对定位、不占 flex 空间。竖向/横向都用基础类 `file-row__guide`。
- 样式：`src/renderer/src/styles/files.css:202-212` 保持原有基础规则（`z-index:-1`、`background: var(--tree-guide)`、`pointer-events:none`），新增横向类只补 `height: 1px`（宽度由行内 `width` 给）。无新增主题令牌，深浅主题复用既有 `tokens.css:82` / `:151`。
- 交互与无障碍：仍只使用 `aria-hidden="true"` 的装饰 `span`，不新增 tab 停靠点、不接事件、不改行按钮尺寸、名称与选中/展开逻辑；横向线在 `z-index:-1`，目录展开箭头与文件图标绘制在其上。
- 复用样式：`SearchResults` 不加横向指引；搜索视图仍没有引导线节点，退出搜索恢复目录树后照常显示。
- 调用方：`TreeView` 仍只被 `FilesPane.tsx` 一处挂载，`treeBranchForRow` 只被 `TreeView.tsx:145` 使用（`typecheck` 覆盖）；未改 `App.tsx`、`FilesPane.tsx` 的尺寸接线。
- 术语：`GLOSSARY.md:24` 新增「横向指引」。
- 更正记录：上一份 `docs/changes/2026-12-25-tree-indent-guides.md` 记录的是“无横钩”的中间阶段，其顶部已加注指向本文；最终行为以本文为准。

## 实现核心

1. **横线是父级竖线到图标的延长，而非新的层级体系。** `treeBranchForRow` 不根据 `entry.type` 分支，所有非顶层行都使用同一几何；`left` 直接复用父列 `columnLeft(depth - 1)`，保证横线与竖线在同一列字面上接合。`width = iconLeft - ICON_CLEARANCE - left` 让终点随尺寸档的箭头槽/图标槽右移，在图标左缘前固定留出 4px（小/中/大三档线长分别恒为 `22 / 23 / 24px`）。
2. **目录行横线穿过自身箭头下方。** 横向线仍走行内的绝对定位装饰层（`z-index:-1`），目录行的展开箭头是非定位内容，正常绘制在它上面；因此线视觉上像一条树枝接入箭头/图标，而不是覆盖在箭头文字之上。
3. **竖向与横向共用同一常量与主题。** 新增 `ROW_GAP=6` 镜像 `files.css` 的行内 `gap: 6px`，`ICON_CLEARANCE=4` 只定义在 `tree-guides.ts`；两者与 `--ui-scale` 行高、`--icon-caret` 箭头槽一样是虚拟渲染所需的数值镜像，E2E 用实际 DOM 的 `iconRect.left - (line.left + line.width)` 与色值逐行验证。
4. **保留既有竖向语义。** 不自作主张修改 `treeGuidesForRow` 的竖线起止，`Q14 A` 的 T 形接入由横向 span 叠加实现；新增断言同时覆盖旧竖向层级，避免为了横线破坏已通过的连续/滚动/折叠行为。

## 流程

```mermaid
flowchart LR
  row["TreeView.tsx：TreeRowButton（depth, uiSize）"] --> vertical["tree-guides.ts：treeGuidesForRow\n祖先竖线与线尾（数值不变）"]
  row --> branch["tree-guides.ts：treeBranchForRow（新增）"]
  branch -->|"depth = 0"| none["undefined：不渲染横向 span"]
  branch -->|"depth ≥ 1"| span["TreeView.tsx：.file-row__guide--horizontal\nleft = 父列，top = 行高 / 2，width = 到图标前 4px"]
  span --> css["files.css：.file-row__guide--horizontal\n1px 高、共用 --tree-guide、z-index:-1"]
```

本次只扩展同步渲染的线条几何，没有新增异步或并发路径，因此不画时序图。

## 风险与未验证项

- **本轮未重跑全量 E2E，这是按“只验证涉及场景”的约定收敛。** 已跑新 `tree-guides.spec.ts` 3 条，以及相关 `ui-size.spec.ts`、`theme-files-tools.spec.ts`、`files-local.spec.ts` 共 6 条。上一轮全量 `hints` 时序偶发与 `session-restore` 重连偶发未在本轮暴露，不能据此宣称全量 E2E 稳定全绿；如需发布门禁再跑全量。
- **真实 SSH 目标与非 100% 系统缩放未补测。** 与上一轮相同：本地/SSH 共用 `TreeView`，本轮不触达数据源；真实 Linux 目标 3 例与静默安装 1 例仍为既有跳过。截图与像素采样在 Windows Electron 45.5.0、100% 缩放、默认 1280×800 窗口下完成。
- **横线穿过目录行的展开箭头下方是 Q12 B + Q13 A 的明确结果。** 视觉复核（深色小档选中 `empty` 目录、浅色中档选中 `leaf.ts`、浅色大档选中 `needle.ts`）中箭头和图标仍清楚、线在选中底色上仍可见；若以后希望“目录行只画到箭头前”或“最后一项用圆角收尾”，那是新的造型决策，不在本次范围。
- **低对比装饰的取舍不变。** `--tree-guide` 是弱层级提示而非交互控件指示，深浅主题对比度低于 3:1；线不承载唯一信息，文件名、图标与缩进仍可独立辨认。
- **数值镜像维护点增加 `ROW_GAP`。** 若调整 `files.css` 的 `.file-row` `gap` 或图标槽，需同步 `tree-guides.ts` 的 `ROW_GAP` 与测试期望；`E2E` 的 `iconLeft - branch.right = 4` 检查会在失配时失败。

## 验证证据

| 命令 / 检查 | 结果 |
|---|---|
| `pnpm vitest run tests/unit/tree-guides.test.ts`（实现前） | 失败：新增 `treeBranchForRow` 6 项因函数不存在失败（10 项旧竖向仍通过） |
| `pnpm exec playwright test tests/e2e/tree-guides.spec.ts`（实现前，旧构建） | 失败：3 failed（横向/竖向新选择器与期望的 `.file-row__guide--horizontal` 不存在） |
| `pnpm vitest run tests/unit/tree-guides.test.ts`（实现后） | 通过：16 tests（原 10 + 横向 6） |
| `pnpm typecheck` | 通过，exit 0 |
| `pnpm lint` | 通过，exit 0 |
| `pnpm exec electron-vite build` + `pnpm exec playwright test tests/e2e/tree-guides.spec.ts` | 构建通过；3 passed（6.8s）：覆盖目录行与文件行（其他非目录类型走同一按深度分支）、顶层无横线、折叠/搜索不残留、三档×深浅主题的 `left/top/width/height/颜色/图标前 4px`、父行滚出视口仍保留 |
| `pnpm test` | 通过：60 files / 732 tests；stderr 中 node-pty `AttachConsole failed` 为既有辅助进程噪声 |
| `pnpm exec playwright test tests/e2e/ui-size.spec.ts tests/e2e/theme-files-tools.spec.ts tests/e2e/files-local.spec.ts` | 通过：6 passed（33.7s），尺寸档、浅色文件区/搜索/焦点、本地目录树无回归 |
| 实际面板截图 `.scratch/tree-guides/panel-horizontal-dark-small.png`、`panel-horizontal-light-medium.png`、`panel-horizontal-light-large.png` | 深色小档选中 `empty` 目录、浅色中档选中 `leaf.ts`、浅色大档选中 `needle.ts`：所有非顶层目录与文件都有横线，起于直接父列，止于图标左缘前 4px，目录箭头/文件图标未被覆盖，选中底色上清晰可见 |
| 选中行像素采样 `.scratch/tree-guides/horizontal-pixel-check.json` | DPR 1，深色小档选中 `leaf.ts` 的横线 `22×1px`：线上像素 RGB `(63,80,80)`，其上方 3px 的选中底色 RGB `(21,41,41)`；说明横线绘制在选中底色之上且未压到图标 |

Birdview：复用 `.birdview/architecture.html`（project `cmdpower`，mapId `cmdpower-system`，revision 1，8 modules / 10 relationships，zh；职责/归属未变）；本轮活动见 `.birdview/activity-tree-branch-guides.jsonl` / `.birdview/activity-tree-branch-guides.html`（仅登记 `file-panel`、`visual-system`、`test-suite`）。活动视图已用 1600×1000 的 headless Chrome 渲染复核，无控制台错误，打开显示最终完成记录与检查。
