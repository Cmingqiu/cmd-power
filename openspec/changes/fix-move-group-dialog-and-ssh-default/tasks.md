## 1. 测试先行：默认分组与设置兼容

- [x] 1.1 更新 `tests/unit/tabs-groups.test.ts`：`defaultGroup` 按会话类型返回 `Local` / `SSH`（含“即使有最近分组和主机名也不沿用”的用例）；`addTab` 省略分组时 SSH 归 `SSH`、本地归 `Local`；显式分组保持原样；删除 `rememberGroup` 相关用例。
- [x] 1.2 更新 `tests/unit/settings-store.test.ts`：移除 `recentGroups` 默认值与 patch 断言；新增旧 `settings.json` 含 `recentGroups` 时读取与更新后都不保留该字段的用例。
- [x] 1.3 改写 `tests/e2e/rail.spec.ts` 的「新建会话：分组输入预填最近分组、留空自动归组」：显式在 `Frontend` 建会话后再打开新建界面，分组输入为空；留空创建本地会话落在 `Local` 而不是 `Frontend`；显式填写 `Backend` 仍归 `Backend`。
- [x] 1.4 在 `tests/e2e/tabs.spec.ts` 的 SSH 建会话用例中补充断言：主机管理弹窗的分组输入为空；连接后会话归入 `SSH` 分组，而不是以主机名命名的分组。
- [x] 1.5 运行相关单测与 e2e（`pnpm exec vitest run tests/unit/tabs-groups.test.ts tests/unit/settings-store.test.ts`、`pnpm exec playwright test tests/e2e/rail.spec.ts tests/e2e/tabs.spec.ts`），确认新增断言在实现前失败（红）。

## 2. 实现：固定默认分组与清理最近分组

- [x] 2.1 在 `src/renderer/src/tabs.ts` 固定 `SSH_GROUP = 'SSH'`，把 `defaultGroup` 改为只接收会话类型并返回 `Local` / `SSH`，`addTab` 同步调用；删除 `rememberGroup`。
- [x] 2.2 在 `src/renderer/src/dialogs.tsx` 从 `HostsDialog` 移除 `recentGroups` prop，分组输入初始值改为 `''`，placeholder 改为「留空自动归组：本地终端 → Local，SSH → SSH」。
- [x] 2.3 在 `src/renderer/src/App.tsx` 移除 `recentGroups` 预填/写回与 `rememberGroup` 调用，新建会话分组解析改为「显式输入优先，否则 `defaultGroup(kind)`」。
- [x] 2.4 在 `src/shared/ipc.ts` 与 `src/main/store/settings.ts` 移除 `recentGroups` 字段、默认值和归一化分支；旧设置文件中的该字段读取时忽略。
- [x] 2.5 重跑第 1 节的单测与 e2e，确认转绿且显式分组等既有断言不变。

## 3. 测试先行：移动分组弹框全窗模态层

- [x] 3.1 在 `tests/e2e/rail.spec.ts` 增加用例：右键会话选择「移动到分组…」后，断言 `.dialog-backdrop` 的 boundingBox 覆盖整个视口，弹框主体、分组输入框、取消与移动按钮完整位于视口内且完整可见。
- [x] 3.2 在同用例中填写新分组并点击「移动」按钮完成移动（不按 Enter），断言会话移入新分组、计数同步、弹框关闭；保留既有 Enter 与取消路径覆盖。
- [x] 3.3 运行该用例，确认新增几何/点击断言在实现前失败（红）。

## 4. 实现：PromptDialog 脱离会话栏层叠上下文

- [x] 4.1 在 `src/renderer/src/dialogs.tsx` 的 `PromptDialog` 中用 `react-dom` 的 `createPortal` 把模态层挂到 `document.body`；保持现有 `.dialog-backdrop` / `.dialog` 样式与表单、Enter、取消行为不变。
- [x] 4.2 重跑第 3 节的 e2e 确认转绿；再运行文件面板相关用例（`tests/e2e/connect.spec.ts`、`tests/e2e/files-local.spec.ts`）确认新建目录/文件与重命名的 PromptDialog 无回归。

## 5. 全量验证与收尾

- [x] 5.1 运行 `pnpm test`、`pnpm typecheck`、`pnpm lint`，全部通过。
- [x] 5.2 运行 `pnpm test:e2e`，通过（记录环境跳过的用例）。
- [x] 5.3 运行 `openspec validate "fix-move-group-dialog-and-ssh-default"` 通过。
- [x] 5.4 勾选本文件全部任务，并按 `change-doc` 技能生成本次改动文档，记录红→绿证据与验证结果。
