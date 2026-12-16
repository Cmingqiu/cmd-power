## Why

会话栏的「移动到分组」弹框被右侧工作区遮挡，输入框以外的确认/取消操作区不可用；同时新建 SSH 会话默认沿用最近分组，导致不同主机的新会话都落进同一个 IP 分组（如 `180.184.182.48`），分组名无法反映会话来源。

## What Changes

- 移动分组弹框改为覆盖整窗的模态层，不再受会话栏容器或工作区的裁剪与层叠影响；输入框、取消/移动按钮完整可见可操作，Enter 提交与取消路径保持现有语义。
- 新建会话的默认分组改为固定规则：SSH 会话归入 `SSH`，本地终端归入 `Local`；不再预填或沿用最近使用的分组，显式输入的分组仍然优先。
- 新建会话弹窗的分组输入默认留空，placeholder 更新为「留空自动归组：本地终端 → Local，SSH → SSH」。
- 移除不再被使用的「最近使用分组」预填与持久化（`recentGroups`）及其测试。
- 测试先行：补充能捕获遮挡的弹框几何/可操作性 e2e 断言与默认分组单元测试，再修改实现。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `session-rail`: 「会话默认分组」由“优先最近分组，本地 `Local`、SSH 主机名”改为“本地 `Local`、SSH `SSH`，显式输入优先”；并新增移动分组弹框以全窗模态层呈现、不被裁剪或遮挡的要求。

## Impact

- 渲染层：`src/renderer/src/shell/rail/Rail.tsx`（弹框渲染位置/层级）、`src/renderer/src/dialogs.tsx`（新建会话分组输入默认值与文案）、`src/renderer/src/App.tsx`、`src/renderer/src/tabs.ts`（默认分组与最近分组逻辑）、`src/renderer/src/styles.css` 或 `src/renderer/src/styles/dialogs.css`（如需要模态层样式）。
- 设置/IPC：移除 `recentGroups` 时涉及 `src/shared/ipc.ts`、`src/main/store/settings.ts`；旧 `settings.json` 中的该字段读取时被忽略，不迁移。
- 测试：`tests/e2e/rail.spec.ts`、`tests/unit/tabs-groups.test.ts`、`tests/unit/settings-store.test.ts`（随移除项调整）。
- 规格：关联 `openspec/specs/session-rail/spec.md`；现有会话不自动迁移分组，仍可手动移动。
- 无新增依赖、无对外协议破坏性变更。
