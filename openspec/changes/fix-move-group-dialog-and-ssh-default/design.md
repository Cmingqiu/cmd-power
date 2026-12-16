## Context

两块现状与问题：

1. **移动分组弹框**：`Rail.tsx` 在 `.rail-column` 内渲染 `PromptDialog`，而 `.rail-column`（`rail.css`）带 `backdrop-filter`。按 CSS 规范，带 `backdrop-filter` 的祖先会为 `position: fixed` 的后代创建包含块和层叠上下文，因此 `.dialog-backdrop { position: fixed; inset: 0; z-index: 10 }` 实际只覆盖会话栏，并被绘制在 `.shell__main` 之下；截图里表现为弹框只剩输入框可见，取消/移动按钮被终端区域裁掉。`Menu` 已用 `createPortal` 挂到 `document.body`，所以右键菜单没有同样的问题。
2. **默认分组**：`HostsDialog` 的「分组」输入框预填 `recentGroups[0]`；`App.createGroup()` 留空时调用 `defaultGroup(kind, hostName, recentGroups)`，同样最近分组优先，其次 SSH 用主机名、本地用 `Local`；每次创建都把分组写回 `settings.recentGroups`。连接过名为 IP 的主机后，后续新会话都继承同一个 IP 分组（截图中的 `127.0.0.1` 会话落在 `180.184.182.48` 分组）。

已确认的新行为：SSH 默认分组固定为 `SSH`、本地固定为 `Local`；显式输入仍优先；新建会话界面不再预填最近分组。`session-rail` delta 用 REMOVED「会话默认分组」+ ADDED「会话默认分组规则」替换原需求（旧需求中的“沿用最近分组”场景被移除，不能原样保留在 MODIFIED 块里），并新增「移动分组弹框的模态层」需求。

## Goals / Non-Goals

**Goals:**

- 移动分组弹框以覆盖整窗的模态层呈现，不被会话栏、终端或文件面板裁剪或遮挡；输入框、取消与移动按钮完整可见可操作，Enter 与点击按钮都能完成移动。
- 新建会话留空分组时：SSH 会话归入 `SSH`，本地终端归入 `Local`；分组输入默认留空，不预填最近分组；显式输入的分组优先。
- 移除不再使用的 `recentGroups` 预填与持久化，旧 `settings.json` 中的该字段被安全忽略。
- 测试先行：先写会在当前实现下失败的单元/e2e 断言，再改实现。

**Non-Goals:**

- 不改移动分组弹框的交互结构（仍是输入分组名 + 取消/移动），不新增分组选择器或“重命名分组”功能。
- 不迁移现有会话所在分组，不自动把旧 IP 分组改名或合并。
- 不改会话栏的视觉、宽度、折叠等其它行为；不改主机管理弹窗除分组默认值与提示文案之外的功能。
- 不改其它弹窗的视觉样式或整体层叠体系；只让 `PromptDialog` 成为不依赖调用位置的全窗模态。
- 不把 SSH 默认分组名做成设置项。

## Decisions

### D1：在 `PromptDialog` 内用 portal 挂到 `document.body`

根因是弹框的 DOM 位置在带 `backdrop-filter` 的 `.rail-column` 内，而不是弹框样式本身。`PromptDialog` 是通用的模态壳，`FilesPane` 也在用；让它在自己内部 `createPortal(..., document.body)`，调用方不再需要关心所在容器是否创建包含块或层叠上下文，`.dialog-backdrop` 的 `position: fixed; inset: 0` 恢复为相对视口定位。

- 保留现有 `.dialog-backdrop` / `.dialog` 样式与 `z-index: 10`；portal 节点位于 `#root` 之后，在根层叠上下文中排在应用内容之后，`statusbar` 等同样是 `z-index: 10` 的元素不会盖住它。
- 不改 `Rail.tsx` 的状态流（`movingId`、右键菜单、提交/取消回调都留在原处），最小改动。
- **备选方案**：
  1. 去掉 `.rail-column` 的 `backdrop-filter`：会改变侧栏视觉，且其它 fixed 后代仍可能踩到同样的包含块问题。放弃。
  2. 把 `movingId` 提升到 `App` 并在顶层渲染弹框：需要把 Rail 的局部状态和菜单联动上提，改动面更大。放弃。
  3. 只给 `Rail.tsx` 里的 `PromptDialog` 包 portal：能修当前症状，但把“模态必须挂到 body”的约束分散到调用方；`PromptDialog` 自身保证更彻底。放弃。

**验证方式**：e2e 读取 `.dialog-backdrop` 的 boundingBox 与 `window.innerWidth/innerHeight` 对比（必须铺满视口），断言弹框主体与三个控件完整位于视口内；再用 Playwright 点击「移动」按钮（被遮挡时点击会因命中检测失败而失败），并保留 Enter 与取消路径的断言。

### D2：默认分组只按会话来源固定

- `tabs.ts` 固定 `SSH_GROUP = 'SSH'`；`defaultGroup(kind: TabKind)` 只返回 `LOCAL_GROUP`（`Local`）或 `SSH_GROUP`（`SSH`），不再接收 `hostName` 与 `recentGroups`。`addTab` 在调用方未给分组时调用 `defaultGroup(tab.kind)`。
- `HostsDialog` 移除 `recentGroups` prop；分组输入 state 初始值改为 `''`，placeholder 改为「留空自动归组：本地终端 → Local，SSH → SSH」。
- `App.tsx` 新建会话时分组的解析规则：`raw.trim() || defaultGroup(kind)`；显式输入（trim 后非空）优先。SSH 与本地都走同一规则，由 `kind` 决定默认值。
- 不保留“最近分组”作为隐藏兜底，也不把最近分组仅用于预填——预填正是把不同主机的新会话带进同一个旧分组的来源；`defaultGroup` 的单元测试与新建会话 e2e 覆盖“有旧分组历史时输入仍为空、留空不沿用”。

### D3：删除 `recentGroups`，不升级 schemaVersion

`recentGroups` 在移除预填和默认兜底后没有任何读取方，继续保留只会让设置里出现误导性的死字段。

- 从 `src/shared/ipc.ts` 的 `AppSettings` 与 `DEFAULT_APP_SETTINGS` 删除该字段；从 `src/main/store/settings.ts` 的 `normalizeSettings` 删除对应分支；`App.tsx` 不再把分组写回设置。
- 旧 `settings.json` 里残留的 `recentGroups` 在 `normalizeSettings` 返回的对象里被自然丢弃，下次 `settings:update` 落盘时一并清掉；不改变 `schemaVersion`（没有需要转换的数据）。
- 会话与分组本来就不跨重启持久化，因此不涉及会话迁移。

### D4：测试先行，覆盖“红→绿”与全窗几何

- 单元测试：`tests/unit/tabs-groups.test.ts` 覆盖 `defaultGroup('local') === 'Local'`、`defaultGroup('ssh') === 'SSH'`、`addTab` 省略分组时的 SSH/本地默认值、显式分组保留；删除 `rememberGroup` 用例。`tests/unit/settings-store.test.ts` 覆盖旧设置文件含 `recentGroups` 时读取/更新后都不再保留该字段。
- e2e：`rail.spec.ts` 把“预填最近分组”用例改为“默认留空、不沿用最近分组”，并新增弹框全窗几何 + 点击移动断言；`tabs.spec.ts` 用现有 SSH fixture 断言主机管理弹窗分组输入为空、连接后会话归入 `SSH` 而不是主机名分组。
- 红→绿顺序：先提交/运行会在旧实现上失败的断言（旧实现下：新会话弹窗预填旧分组、SSH 归主机名；弹框遮罩宽度仅会话栏宽且按钮被裁），再实施 D1–D3 使它们转绿；最后跑全量 `pnpm test`、`pnpm typecheck`、`pnpm lint`、`pnpm test:e2e`。

## Risks / Trade-offs

- **portal 影响文件面板的 `PromptDialog`**：新建目录/文件、重命名也走 `PromptDialog`，DOM 位置从 `.files` 内变为 `body` 直接子节点。现有 e2e 用全局 `page.getByRole('dialog')` 定位，不依赖父容器；实施后重跑 `connect.spec.ts`、`files-local.spec.ts` 验证。
- **模态与其它同层元素的层叠**：`.dialog-backdrop` 仍是 `z-index: 10`，与 statusbar 相同；依赖 portal 节点位于 `#root` 之后的文档顺序。e2e 的点击可操作性断言可捕获被遮挡；若仍被盖住，将 `.dialog-backdrop` 的 `z-index` 提到更高于应用内容。
- **移除 `recentGroups` 的兼容性**：旧设置文件会多出一个未知字段；`normalizeSettings` 只挑已知字段，读取安全，更新后自动清理。旧版本降级回退时该字段缺失会按默认 `[]` 处理，无数据损坏。
- **现有会话保留旧分组**：已在 IP 分组里的会话不会自动改名；这是明确 Non-Goal，用户可手动移动或关闭会话，空分组会自动消失。新会话不会再进入旧分组。
- **`SSH` 分组名与用户自建同名分组合并**：分组按名称聚合是既有语义，固定名 `SSH` 会与用户已有的 `SSH` 分组合并；可接受，用户可自行移动。
- **e2e 时间的增加**：新增弹框用例复用 `rail.spec.ts` 的本地会话启动；SSH 默认分组断言并入 `tabs.spec.ts` 现有用例，不新增 SSH 启动。

## Migration Plan

- 无需数据迁移：旧 `settings.json` 的 `recentGroups` 在读取时被忽略、下次写入时被丢弃；会话分组不持久化。
- 实施顺序：按 `tasks.md` 先补默认分组单元/e2e 断言（红）并实现 D2/D3，再补弹框几何/点击断言（红）并实现 D1，最后全量验证并更新任务清单与改动文档。
- 回滚：改动是纯渲染层 + 设置字段删除；回滚代码后旧设置文件仍可读取（缺字段回落默认值），无不可逆数据变更。

## Open Questions

无。SSH 固定分组名按已确认的 `SSH` 执行。
