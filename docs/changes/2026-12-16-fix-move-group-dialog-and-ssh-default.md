# 移动分组弹框全窗模态层与 SSH 默认分组

| 项 | 值 |
|---|---|
| 日期 | 2026-12-16 |
| 规模 | M |
| 改动文件 | `src/renderer/src/tabs.ts`、`src/renderer/src/dialogs.tsx`、`src/renderer/src/App.tsx`、`src/shared/ipc.ts`、`src/main/store/settings.ts`（修改）；`tests/unit/tabs-groups.test.ts`、`tests/unit/settings-store.test.ts`、`tests/e2e/rail.spec.ts`、`tests/e2e/tabs.spec.ts`（修改）；`openspec/changes/fix-move-group-dialog-and-ssh-default/*`（新增计划产物） |
| 验证 | 已通过：`pnpm test`（43 files / 529 tests）、`pnpm typecheck`、`pnpm lint`、`pnpm test:e2e`（53 passed / 4 skipped，exit 0）、`openspec validate "fix-move-group-dialog-and-ssh-default"`；未覆盖：真实 Linux 目标、macOS/Linux、打包安装产物 |

## 改了什么

- 「移动到分组」弹框的模态层改为挂到 `document.body`，遮罩铺满整个窗口，不再被会话栏的 `backdrop-filter` 包含块限制在侧栏宽度内，也不再被终端/工作区压在下面；输入框、取消与移动按钮完整可见，Enter 与点击按钮都能完成移动。
- 新建会话留空分组时改为固定规则：SSH 会话归 `SSH`，本地终端归 `Local`；分组输入默认留空、不再预填最近分组；显式输入仍优先。
- 删除不再使用的 `recentGroups` 设置字段与持久化；旧 `settings.json` 中残留的该字段读取时被忽略、下次更新后不再写回。

## 影响面

- 直接调用方：`src/renderer/src/shell/rail/Rail.tsx:179` 与 `src/renderer/src/files/FilesPane.tsx:759` 渲染 `PromptDialog`；现在这两处（含文件面板的新建目录/文件、重命名）都通过 portal 挂到 body。`src/renderer/src/App.tsx:594` 渲染 `HostsDialog`，不再传 `recentGroups`；`App.tsx:226` 的 `createGroup` 简化为 `raw.trim() || defaultGroup(kind)`，调用点为 `:601`（SSH）与 `:605`（本地）；另一处 `defaultGroup` 调用在 `src/renderer/src/tabs.ts:69`。
- 间接影响：`src/main/store/settings.ts:61` 的 `normalizeSettings` 不再读取 `recentGroups`；`src/shared/ipc.ts:289` 的 `AppSettings` 与 `:313` 的 `DEFAULT_APP_SETTINGS` 移除该字段。设置读写走全量归一化，旧字段在下次 `settings:update` 落盘时被清掉；会话分组不跨重启持久化。
- 未确认的调用方：`grep -rn "recentGroups\|rememberGroup" src` 仅剩测试中的旧设置兼容用例；`grep -rn "PromptDialog" src` 只命中 `dialogs.tsx`（定义）、`Rail.tsx:179`、`FilesPane.tsx:759`；`grep -rn "defaultGroup(" src` 只命中 `tabs.ts` 与 `App.tsx`。

## 实现核心

1. **阻断点在 `.rail-column` 的 `backdrop-filter`，修复放在 `PromptDialog`。** `rail.css:15-16` 的 `backdrop-filter` 会为 `position: fixed` 的后代创建包含块与层叠上下文，所以 `Rail.tsx:179` 里的 `.dialog-backdrop` 只覆盖 252px 左右的会话栏，并被后面的 `.shell__main` 压住（红测实测遮罩宽 251、视口宽 1280）。在 `dialogs.tsx:319-344` 用 `createPortal(..., document.body)` 把模态层移出该容器，样式与 `z-index: 10` 不变；`PromptDialog` 自己保证全窗，调用方无需感知容器。`Menu.tsx` 早已用同样方式挂 body，行为一致。
2. **默认分组只由会话类型决定。** `tabs.ts:13` 固定 `SSH_GROUP = 'SSH'`；`tabs.ts:201-203` 的 `defaultGroup(kind)` 只返回 `Local` / `SSH`，不再接收主机名或最近分组；`addTab`（`tabs.ts:69`）与 `App.tsx:226-229` 的 `createGroup` 显式输入优先。`HostsDialog` 的分组初始值改为 `''`（`dialogs.tsx:25`），placeholder 更新为「本地终端 → Local，SSH → SSH」（`:102`），切断了旧 IP 分组被反复沿用的入口。
3. **`recentGroups` 随预填逻辑一起删除。** 去掉 `AppSettings` 字段、默认值、`normalizeSettings` 分支与 `App` 的写回；不升 `schemaVersion`，因为旧文件只是在归一化时丢弃一个未知字段，不需要数据转换。

## 流程

```mermaid
flowchart LR
  Rail["Rail.tsx:179 PromptDialog（未改）"] --> PD["dialogs.tsx:319 PromptDialog createPortal"]
  Files["FilesPane.tsx:759 PromptDialog（未改）"] --> PD
  PD --> Body["document.body 全窗遮罩"]
  Hosts["App.tsx:594 HostsDialog"] --> Input["dialogs.tsx:25 分组输入默认空"]
  Hosts --> Create["App.tsx:226 createGroup"]
  Create --> Default["tabs.ts:201 defaultGroup(kind)"]
  Default --> Local["Local 本地"]
  Default --> SSH["SSH 远程"]
  Old["旧 settings.json（未改）"] -.-> Normalize["settings.ts:61 normalizeSettings 忽略 recentGroups"]
```

## 风险与未验证项

- `PromptDialog` 改为 portal 后，文件面板的新建目录/文件与重命名弹窗 DOM 位置也变为 `body` 直接子节点；`connect.spec.ts`、`files-local.spec.ts` 已通过，未发现依赖旧结构的调用方。
- 首次全量 `pnpm test:e2e` 有 1 例失败：`tests/e2e/hints.spec.ts:428` 的本地终端多候选浮层在 `type('cand t')` 后未出现（超时）；隔离重跑该用例通过，第二次全量重跑 53 passed / 4 skipped 全绿。未进一步复现/定位，记录为疑似偶发，与本改动的调用路径无直接关联。
- `pnpm test` 期间 `node-pty` 子进程两次打印 `AttachConsole failed`，退出码为 0、43 文件/529 用例全部通过；属既有环境噪声。
- 旧会话若已在 IP 分组内，本次不自动改名或迁移（Non-Goal）；新会话不再进入旧分组，可手动移动。
- 仅在本机 Windows 11、Electron 环境验证；`real-target` 的 3 例与安装包静默安装的 1 例按环境条件跳过。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm exec vitest run tests/unit/tabs-groups.test.ts tests/unit/settings-store.test.ts`（实现前） | 红：4 失败（`defaultGroup('ssh')` 抛错/返回旧值、`addTab` 得 `prod-01`、旧 `recentGroups` 仍在返回对象中） |
| `pnpm exec playwright test tests/e2e/rail.spec.ts tests/e2e/tabs.spec.ts`（实现前） | 红：新会话分组输入预填 `Frontend`；SSH 会话落在 `imported-box` 而非 `SSH`；弹框遮罩宽 251 vs 视口 1280 |
| `pnpm exec vitest run tests/unit/tabs-groups.test.ts tests/unit/settings-store.test.ts`（实现后） | 通过：17 tests |
| `pnpm exec playwright test tests/e2e/rail.spec.ts tests/e2e/connect.spec.ts tests/e2e/files-local.spec.ts` | 通过：7 passed（含 `rail.spec.ts:358` 弹框几何/取消/点击移动、`:425` 新建会话分组） |
| `pnpm exec playwright test tests/e2e/tabs.spec.ts` | 通过：1 passed（`tabs.spec.ts:77` SSH 归 `SSH` 分组） |
| `pnpm test` | 通过：43 test files / 529 tests（`tabs-groups` 8、`settings-store` 9） |
| `pnpm typecheck` | 通过（exit 0） |
| `pnpm lint` | 通过（exit 0） |
| `pnpm test:e2e`（第二次全量） | 通过：53 passed / 4 skipped，exit 0；包含 `rail.spec.ts:358`、`:425` 与 `tabs.spec.ts:77` |
| `openspec validate "fix-move-group-dialog-and-ssh-default"` | 通过（valid: true，0 issues） |
