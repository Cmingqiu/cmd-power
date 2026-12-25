# 横向指引收尾：目录不画横线，最后一项用圆角 `└`

| 项 | 值 |
|---|---|
| 日期 | 2026-12-25 |
| 规模 | M（跨 3 个源码/样式文件、2 个测试文件与 2 份改动文档，外加 Birdview 记录；无新依赖、无新分层） |
| 改动文件 | 修改：`src/renderer/src/files/tree-guides.ts`、`src/renderer/src/files/TreeView.tsx`、`src/renderer/src/styles/files.css`、`tests/unit/tree-guides.test.ts`、`tests/e2e/tree-guides.spec.ts`、`GLOSSARY.md`、`docs/changes/2026-12-25-tree-branch-guides.md`（补指向本文的更正说明）；新增：`docs/changes/2026-12-25-tree-guide-elbows.md`、`.birdview/activity-tree-guide-elbows.jsonl`、`.birdview/activity-tree-guide-elbows.html` |
| 验证 | 本轮按影响范围定向验证：新增分支模式单测先红后绿（guide 20 tests；`pnpm test` 60 files / 736 tests）、`pnpm typecheck`、`pnpm lint`、`tests/e2e/tree-guides.spec.ts` 先 3 failed 后 4 passed、相关 `ui-size` / `theme-files-tools` / `files-local` 6 passed、三张实际面板截图与选中行弯角像素采样。未重跑全量 E2E；未覆盖：真实 Linux 目标 3 例与静默安装 1 例（既有跳过） |

## 改了什么

按最终选择（Q12 A / Q15 A / Q16 A）收紧横向指引规则：

- **只有非目录行**（普通文件、符号链接等）画横向指引；目录行不再画任何横线。
- 非目录行若不是父目录的最后一个可见直接子项：使用普通 T 形横线，从直接父列到条目图标左缘前 `4px`，父列继续向下。
- 非目录行若是父目录的最后一个可见直接子项：使用 `4px` 内圆角 `└` 收尾；父列竖线在这一行的横线中心右转并停止，不再延伸到行底。横线仍到图标左缘前 `4px`。
- 若父目录的最后一个可见直接子项是目录（没有可见文件子项）：不做圆角，父列保持原来的全高竖线到最后一个可见后代行底。
- 顶层条目不画横向指引；线宽 `1px`、共用 `--tree-guide`、悬停/选中不单独变色、纯装饰与无障碍语义都不变。

## 影响面

- 规则入口：`src/renderer/src/files/tree-guides.ts:57-60` 新增纯函数 `treeBranchMode(depth, isDir, nextDepth)`，返回 `none | plain | elbow`；`depth=0` 或目录 → `none`；非目录且没有下一行或下一行更浅 → `elbow`；其余非目录 → `plain`。`treeBranchForRow` 的几何坐标与 `treeGuidesForRow` 的纵向坐标均未改。
- 树行渲染：`src/renderer/src/files/TreeView.tsx:115` 用当前行与下一可见行的深度决定 `branchMode` 并传给 `TreeRowButton`。`:192` 在 `elbow` 行省略会被弯角取代的直接父列整高竖线；`:203-209` 在 `plain` 行渲染 `.file-row__guide--horizontal`；`:210-217` 在 `elbow` 行渲染 `.file-row__guide--elbow`（自父列、行顶起，宽到图标前 4px，高至横线中心加 1px）。目录行不产生任何横向或弯角节点。
- 样式：`src/renderer/src/styles/files.css:214-219` 新增弯角规则：左、下各 `1px solid var(--tree-guide)`，左下 `border-bottom-left-radius: 4px`，背景透明；仍继承 `.file-row__guide` 的绝对定位、`z-index:-1` 与 `pointer-events:none`。`:210-212` 的普通横线 `height:1px` 保留。
- 术语与组件边界：`GLOSSARY.md:24` 的「横向指引」定义同步限定为“非顶层非目录条目”；`App.tsx`、`FilesPane.tsx`、`tokens.css` 本轮未改，上一轮的三档尺寸接线与深浅令牌保持有效。
- 测试：`tests/unit/tree-guides.test.ts:80` 新增 `treeBranchMode` 的 4 条规则测试；`tests/e2e/tree-guides.spec.ts` 现有 4 条用例覆盖 `none/plain/elbow` 三种行、目录同行无横线、最后一项竖线中心停止、纯目录父级不提前收尾、三档×深浅主题、折叠/搜索与滚动。`ui-size` / `theme-files-tools` / `files-local` 重跑确认尺寸、浅色表面、焦点与本地树无回归。
- 更正记录：`docs/changes/2026-12-25-tree-branch-guides.md` 顶部已注明其“所有非顶层行同一种直线横线”的记录已被本文取代；最终行为以本文为准。

## 实现核心

1. **用平铺 DFS 的下一行深度识别末尾文件。** `TreeView` 已经是按深度优先展平的行列表：非目录行没有子行，因此它的下一行只会是同级兄弟（同深度）或离开父目录（更浅）。当 `depth>0 && !isDir && (nextRow === undefined || nextRow.depth < depth)` 时，它就是父目录的最后一个可见直接子项，使用 `elbow`；否则非目录使用 `plain`。目录行始终 `none`。这不需要父指针、子树列表或 DOM 测量，虚拟滚动卸载父行后仍成立。
2. **弯角同时替代直接父列的本行竖线。** 此前每行按 `depth` 给每个祖先画整高竖线；在新模式下，`elbow` 行会把 `level === depth - 1`（直接父列）的 `.file-row__guide--vertical` 跳过，改由 `.file-row__guide--elbow` 从行顶画到行中心：CSS 盒 `top:0`、`height = branch.top + 1`，`border-left` 负责竖边、`border-bottom` 负责横边，`4px` 左下圆角把二者接起来，`border-bottom` 落在与普通 T 形横线相同的 `y`（行中心到中心 + 1px）。更高祖先的整高列不改，因此在多层嵌套里只有直接父列在最后文件处停止，外层列仍按自己的规则延续。
3. **纯目录父级不会误收尾。** 如果最后一个可见直接子项是目录，`treeBranchMode` 对其返回 `none`，不截断任何父列；该父目录的竖线仍逐行整高画到最后一个可见后代行底（新增 E2E 用 `folders/sub/keep.txt` 固定这一边界）。
4. **保持原有静态装饰语义。** 普通横线仍是行内绝对定位 `span`；弯角是同层 `span` 的边框，`aria-hidden="true"`、`z-index:-1`、`pointer-events:none` 原样继承；不改任何按钮尺寸、命中区、焦点顺序或 ARIA 树结构。

## 流程

```mermaid
flowchart LR
  next["TreeView.tsx：nextRow?.depth 与 entry.type"] --> mode["tree-guides.ts：treeBranchMode(depth, isDir, nextDepth)"]
  mode -->|"depth = 0 或目录"| none["none：无横向节点，祖先竖线原样"]
  mode -->|"非目录且 nextDepth ≥ depth"| plain["plain：渲染 .file-row__guide--horizontal"]
  mode -->|"非目录且 nextDepth < depth 或无下一行"| elbow["elbow：跳过直接父列竖线，渲染 .file-row__guide--elbow"]
  plain --> paint["行中心到图标前 4px，1px × var(--tree-guide)"]
  elbow --> paint
  elbow --> stop["父列在横线中心停止；4px 内圆角由 border 规则形成"]
```

全部仍是同步渲染计算，没有新增异步或并发路径。

## 风险与未验证项

- **按约定未重跑全量 E2E。** 已跑新 `tree-guides.spec.ts` 4 条与相关 `ui-size` / `theme-files-tools` / `files-local` 6 条；上一轮全量 E2E 中 `hints` 时序偶发与 `session-restore` 重启重连偶发未在本轮复验，不能据此宣称全量 E2E 稳定全绿；合并/发布前仍应以全量作为门禁。
- **未补测真实 SSH 目标、非 100% 系统缩放。** 本地/SSH 共用 `TreeView`，本轮未触达数据源；真实 Linux 3 例与静默安装 1 例仍为既有跳过。截图与像素采样在 Windows Electron 45.5.0、100% 缩放、默认 1280×800 窗口下完成。
- **“最后一项”依据当前可见行。** 隐藏文件开关、搜索替换树、折叠都会改变可见行；末尾文件的判定按当前可见行实时变化。当前本地与远端数据源都把目录排在非目录前，文件组的最后一项就是父目录的最后一个可见直接子项；若未来改变排序，仍按“最后一个可见直接子项是目录则不弯角、只画到后代行底”的规则工作，不会误把普通文件当末尾。
- **圆角由 CSS 边框绘制，未做分数 DPR 光学调优。** 4px 半径在小/中/大三档固定；未在 125%/150% 等系统缩放下目测，实际 `border-bottom-left-radius` 与弯角盒尺寸已由 E2E 在 100% 下断言。
- **低对比弱提示的取舍不变。** `--tree-guide` 低于交互控件 3:1 门槛，层级仍由缩进、文件名、图标与目录箭头共同表达。

## 验证证据

| 命令 / 检查 | 结果 |
|---|---|
| `pnpm vitest run tests/unit/tree-guides.test.ts`（实现前） | 失败：新增 `treeBranchMode` 4 项因函数不存在失败；原 16 项通过 |
| `pnpm exec playwright test tests/e2e/tree-guides.spec.ts`（实现前，旧构建） | 3 failed / 1 passed：目录行仍有普通横线、无圆角节点；滚动用例命中非末尾普通文件，旧行为恰好符合新预期而通过 |
| `pnpm vitest run tests/unit/tree-guides.test.ts`（实现后） | 通过：20 tests（原 16 + 分支模式 4） |
| `pnpm typecheck`、`pnpm lint` | 均通过，exit 0 |
| `pnpm exec electron-vite build` + `pnpm exec playwright test tests/e2e/tree-guides.spec.ts` | 构建通过；4 passed（9.0s）：目录无横线、普通 T、末尾 `4px` 圆角、竖线中心停止、纯目录父级不提前收尾、三档×深浅主题、折叠/搜索、滚动 |
| `pnpm test` | 通过：60 files / 736 tests；stderr 中 node-pty `AttachConsole failed` 为既有辅助进程噪声 |
| `pnpm exec playwright test tests/e2e/ui-size.spec.ts tests/e2e/theme-files-tools.spec.ts tests/e2e/files-local.spec.ts` | 通过：6 passed（34.6s） |
| 实际面板截图 `.scratch/tree-guides/panel-elbow-dark-small.png`、`panel-elbow-light-medium.png`、`panel-elbow-light-large.png` | 深色小档选中 `needle.ts`、浅色中档选中 `leaf.ts`、浅色大档选中 `empty` 目录：目录行（含 `empty` / `src` / `nested`）无横向线；`leaf.ts` 为普通 T；`needle.ts` / `index.ts` / `readme.md` 为圆角 `└`；最后一项父列在横线中心停止。纯目录父级不提前收尾的边界由 E2E 的 `folders/sub/keep.txt` 场景覆盖 |
| 选中行像素采样 `.scratch/tree-guides/elbow-pixel-check.json` | DPR 1，深色小档选中 `needle.ts` 的弯角盒 `22×13px`、`border-bottom-left-radius: 4px`；竖边与横边的线上像素均为 RGB `(63,80,80)`，周围选中底色为 RGB `(21,41,41)`，弯角确实绘制在选中底色之上 |

Birdview：复用 `.birdview/architecture.html`（project `cmdpower`，mapId `cmdpower-system`，revision 1，8 modules / 10 relationships，zh；职责/归属未变）；本轮活动见 `.birdview/activity-tree-guide-elbows.jsonl` / `.birdview/activity-tree-guide-elbows.html`（仅登记 `file-panel`、`visual-system`、`test-suite`）。活动视图已以 1600×1000 的 headless Chrome 渲染复核，无控制台错误，打开显示最终完成记录与检查。
