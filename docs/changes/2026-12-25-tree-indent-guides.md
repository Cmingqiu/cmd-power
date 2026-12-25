# 右侧文件树缩进引导线

> 后续按需求补充了横向指引，最终行为以[横向指引](2026-12-25-tree-branch-guides.md)为准；本文保留无横线阶段的实现记录。

| 项 | 值 |
|---|---|
| 日期 | 2026-12-25 |
| 规模 | N（跨 6 个源码/样式文件与 2 个新增测试文件；无新依赖、无新分层） |
| 改动文件 | 修改：`GLOSSARY.md`、`src/renderer/src/App.tsx`、`src/renderer/src/files/FilesPane.tsx`、`src/renderer/src/files/TreeView.tsx`、`src/renderer/src/styles/files.css`、`src/renderer/src/styles/tokens.css`；新增：`src/renderer/src/files/tree-guides.ts`、`tests/unit/tree-guides.test.ts`、`tests/e2e/tree-guides.spec.ts`、`.birdview/activity-tree-indent-guides.jsonl`、`.birdview/activity-tree-indent-guides.html` |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`pnpm test`（60 files / 726 tests）、`tests/e2e/tree-guides.spec.ts`（3 passed）、三档与深浅主题实际面板截图复核；全量 E2E 两次均为 4 skipped，另有改动路径之外的失败且隔离重跑通过（见风险）。未覆盖：既有跳过的真实 Linux 目标 3 例与静默安装 1 例 |

## 改了什么

右侧文件面板的目录树增加了缩进引导线：每个可见祖先占一列，对齐其展开箭头中心；祖先列贯穿该行整高，已展开且有可见后代的目录再从箭头槽下沿向行底补一段线尾。竖线跨行无缝，随最后一个可见后代结束；折叠、过滤、加载或搜索替换目录树时不残留，父行滚出视口后仍由可见后代保留对应列。只加在本地与 SSH 共用的目录树，搜索结果、折叠窄条和文件预览不加。

引导线为常驻、静态、不可交互的装饰层：三档统一 `1px`，小/中/大行高与虚拟滚动步进统一为 `24 / 28 / 31px`（修正原先步进恒为 `24px` 导致的中、大档行重叠），并新增深浅主题令牌 `--tree-guide`。

## 影响面

- 尺寸接线：`App.tsx:625`、`:648` 把 `settings.uiSize` 交给两个 `<FilesPane>`；`FilesPane.tsx:64` 新增 `Props.uiSize`，`:712` 传给 `TreeView`；`TreeView.tsx:26` 新增同名 prop。只影响右侧文件面板的树几何，不改 IPC、主进程、preload 或其他面板调用方。
- 虚拟滚动：`TreeView.tsx:44` 从 `treeRowHeight(uiSize)` 取真实行高；`:55-61` 的 `computeWindow`、`:85` 的容器总高、`:95` 的行定位与高度共用它。`src/renderer/src/virtual-window.ts` 本身未改，仍只消费传入的 `rowHeight`。
- 复用样式：`files.css:183-186` 的 `.files .file-row` 现在始终 `position: relative; isolation: isolate`，原选中态里的 `position: relative` 已收口到基类；`files.css:202-208` 新增 `.files .file-row__guide`。`SearchResults` 复用 `.file-row` 但不会生成引导线节点。
- 主题：`tokens.css:82` 深色 `--tree-guide: rgba(255, 255, 255, 0.18)`，`tokens.css:151` 浅色 `#a7bab5`；全部层级与状态共用，不在悬停/选中时单独变色。
- 语义与交互：引导线是按钮内的绝对定位 `<span>`，只承担绘制，`aria-hidden="true"`、`pointer-events: none`，不改树角色、名称、焦点顺序、点击/右键/拖拽/键盘行为与任何现有点击热区。
- 术语：`GLOSSARY.md:23` 记录「缩进引导线」及不叫法。
- 未确认的调用方：`ROW_HEIGHT` 旧导出全仓无引用（检索 `ROW_HEIGHT` 仅见 `TreeView.tsx`），已删除；`TreeView` 只有 `FilesPane.tsx` 一处挂载，`FilesPane` 只有 `App.tsx` 两处挂载，均由 `typecheck` 覆盖。

## 实现核心

1. **几何映射只放进纯函数模块。** `src/renderer/src/files/tree-guides.ts:12-35` 的 `treeRowHeight` 提供三档行高；`treeGuidesForRow` 按 `8 + level × 14 + 箭头槽半宽` 算出对齐展开箭头中心的列，并给有可见后代的目录追加从 `(行高 + 箭头槽高) / 2` 到行底的线尾。行高与箭头槽宽（`24/28/31px`、`12/14/16px`）是 `tokens.css` 派生值的数值镜像：虚拟滚动需要同步数值，单测与 E2E 锁定两侧结果。
2. **用展平后的相邻行决定线尾，不改树结构。** `TreeView.tsx:87-106` 仍是平铺绝对定位行；`hasVisibleDescendants = nextRow.depth > depth` 直接利用 DFS 展平结果。每行按 `depth` 生成祖先整高列（`TreeView.tsx:144`、`:180-187`），不需要查 DOM 父节点或跨行测量；因此父行被虚拟滚动卸载后，后代行仍能保留它的列，最后一个后代之后的行也不会再画该列。
3. **层级用叠放次序处理，不挤占布局。** 行按钮建立独立层叠上下文，引导线用 `z-index: -1` 位于行悬停/选中底色之上、箭头与文字之下（`files.css:183-186`、`:202-208`）；绝对定位使其不参与 flex 布局，也不接收指针。
4. **行高是虚拟几何的唯一输入。** 三档同时更新 `TreeView` 的可见窗口、总高、行盒高度与位置；引导线线尾复用同一 `rowHeight`，避免线高与真实按钮高脱节。

## 架构

```mermaid
flowchart TB
  subgraph render["渲染层（改）"]
    app["App.tsx：传入 settings.uiSize"]
    files["FilesPane.tsx：Props.uiSize"]
    tree["TreeView.tsx：行盒 / 可见窗口 / 线尾判断"]
    guide["tree-guides.ts（新增）：treeRowHeight / treeGuidesForRow"]
    styles["files.css / tokens.css：.file-row__guide / --tree-guide"]
  end
  virtual["virtual-window.ts [未改]：computeWindow"]
  unit["tests/unit/tree-guides.test.ts（新增）"]
  e2e["tests/e2e/tree-guides.spec.ts（新增）"]
  app --> files --> tree
  tree --> guide
  tree -. "传入真实行高" .-> virtual
  styles -. "样式与颜色" .-> tree
  unit -. "断言几何" .-> guide
  e2e -. "启动 Electron 断言" .-> tree
```

## 流程

```mermaid
flowchart LR
  rows["FilesPane.tsx：rows（entry, depth）"] --> height["TreeView.tsx：treeRowHeight(uiSize)"]
  height --> window["virtual-window.ts：computeWindow（未改）"]
  height --> next{"TreeView.tsx：nextRow.depth > depth?"}
  next -->|是| own["tree-guides.ts：祖先整高列 + 自己线尾"]
  next -->|否| ancestors["tree-guides.ts：仅祖先整高列"]
  own --> paint["TreeRowButton：span.file-row__guide"]
  ancestors --> paint
  paint --> style["files.css：1px × var(--tree-guide)"]
```

全部为同步渲染计算，没有新增异步或并发流程，因此不画时序图。

## 风险与未验证项

- **全量 E2E 未稳定全绿，但失败均不在本次改动路径。** 第一次全量 `pnpm test:e2e`：134 passed / 4 skipped / 1 failed，失败为 `tests/e2e/hints.spec.ts:417`（SSH 退格后「继续输入」的 ghost 可见性），该用例单独重跑通过；第二次全量：133 passed / 4 skipped / 2 failed，失败变为 `tests/e2e/hints.spec.ts:459`（本地候选浮层）与 `tests/e2e/session-restore.spec.ts:171`（重启后 SSH 当前页自动重连在 20s 内仍为 closed），两条单独重跑均通过。`hints.spec.ts` 的时序偶发在已有 `docs/changes/2026-12-17-ui-size-setting.md` 中已记录；本次未改 hint 或会话恢复路径。新增 `tree-guides.spec.ts` 在两次全量及单独运行中均通过。
- **真实 SSH 目标的引导线未单独断言。** 新 E2E 只用本地源驱动；远端没有独立渲染路径——本地/SSH 共用 `FilesPane → TreeView`，`App.tsx:625` 与 `:648` 两处都传 `uiSize`，既有远端面板 E2E 均通过。真实 Linux 目标的 3 例与静默安装 1 例仍为既有跳过。
- **未覆盖非 100% 系统缩放与真实 Linux 桌面。** 本机 Windows Electron 45.5.0、100% 缩放下验证了三档；线宽固定 1 CSS px，未对分数 DPR 做光学补偿。
- **几何常量与 CSS 令牌需同步演进。** `tree-guides.ts:8-10` 中行高与箭头槽宽是 `tokens.css` 的数值镜像；以后改 `--ui-scale`、`--icon-caret` 或 `.file-row` 高度时，要同步更新该映射与测试期望，否则 E2E 会直接报出位置/高度差。
- **引导线是低对比装饰，不承载唯一信息。** 深色 `rgba(255,255,255,.18)`、浅色 `#a7bab5` 在普通/选中底色上约 1.7–1.85:1 / 1.4–1.6:1，低于交互控件 3:1 门槛；这是“弱层级提示、不抢选中强调条”的设计取舍，层级仍由缩进、箭头与文件名共同表达。

## 验证证据

| 命令 / 检查 | 结果 |
|---|---|
| `pnpm vitest run tests/unit/tree-guides.test.ts`（实现前，先落最小桩） | 失败：8 failed / 2 passed（旧行为返回固定 24px 与空引导线数组） |
| `pnpm exec playwright test tests/e2e/tree-guides.spec.ts`（实现前） | 失败：3 failed（期望的 `.file-row__guide` 节点不存在） |
| `pnpm typecheck` | 通过，exit 0 |
| `pnpm lint` | 通过，exit 0 |
| `pnpm test` | 通过：60 files / 726 tests；stderr 中既有 node-pty `AttachConsole failed` 为辅助进程噪声，不影响结果 |
| `pnpm vitest run tests/unit/tree-guides.test.ts`（实现后） | 通过：10 tests |
| `pnpm test:e2e` → 新用例 `tests/e2e/tree-guides.spec.ts` | 通过：3 passed（连续几何与折叠/搜索、三档×深浅、父行滚出视口） |
| `pnpm test:e2e`（第一次全量，11.6 分钟） | 134 passed / 4 skipped / 1 failed（`hints.spec.ts:417`）；该条单独重跑通过 |
| `pnpm exec playwright test`（第二次全量，11.9 分钟） | 133 passed / 4 skipped / 2 failed（`hints.spec.ts:459`、`session-restore.spec.ts:171`）；两条单独重跑 2 passed |
| 实际面板截图：`.scratch/tree-guides/panel-dark-small.png`、`panel-light-medium.png`、`panel-light-large.png`（1280×800，100%） | 三档线的列位、连续性与箭头槽起点肉眼核对通过；图标与文字未被线覆盖，选中行底色上仍可见 |
| 选中行像素采样：`.scratch/tree-guides/pixel-check.json` | 深色小档选中 `needle.ts` 的 3 列引导线在 DPR 1 下各占 1px；线上像素 RGB `(63,80,80)`，相邻底色与行底 `(21,41,41)`，证明线绘制在选中底色之上 |

Birdview：`.birdview/architecture.html`（project `cmdpower`，mapId `cmdpower-system`，revision 1，8 modules / 10 relationships，zh）；本次职责/归属未变，复用原图。活动视图已以 1600×1000 的 headless Chrome 渲染复核，无控制台错误，打开即显示最终完成记录与检查；改动与验证记录见 `.birdview/activity-tree-indent-guides.jsonl` / `.birdview/activity-tree-indent-guides.html`。
