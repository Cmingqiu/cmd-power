# 文件夹上传

| 项 | 值 |
|---|---|
| 日期 | 2026-12-28 |
| 规模 | N |
| 改动文件 | 新增 `src/main/fs/upload.ts`、`tests/unit/upload-local.test.ts`、`tests/integration/upload-folder.test.ts`；修改 `src/shared/ipc.ts`、`src/main/ipc.ts`、`src/preload/index.ts`、`src/renderer/src/api.ts`、`src/renderer/src/error-text.ts`、`src/renderer/src/files/FilesPane.tsx`、`src/renderer/src/dialogs.tsx`、`src/renderer/src/shell/Menu.tsx`、`src/renderer/src/styles/files.css`、`README.md`、`GLOSSARY.md`；更新 `tests/e2e/{connect,theme-overlays,files-local,security}.spec.ts` |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`pnpm test`（62 files / 748 tests）、`pnpm exec electron-vite build`、定向 e2e（7 passed）；未覆盖：真实资源管理器拖入文件夹；全量 e2e 为 133 passed / 4 skipped / 3 failed，其中 2 个 hover 用例单跑通过，`hints.spec.ts:459` 在基线 `d8c2f3c` 上同样失败 |

## 改了什么

SSH 远端文件面板现在可把本机一个或多个文件夹（以及混合拖入的文件）上传到远端：保留所选文件夹自身与内部层级，隐藏文件、空目录照传，链接与特殊文件跳过并提示。底部「上传」与右键菜单都提供「上传文件… / 上传文件夹…」两个入口；同名冲突区分同类和类型不同，合并中的子路径类型不匹配会跳过并继续，失败或取消则立即停止且不回滚。

## 影响面

- 新增主进程编排入口：`src/main/fs/upload.ts:86` 的 `uploadLocalPaths`、`src/main/fs/upload.ts:204` 的 `checkUploadConflicts`；被 `src/main/ipc.ts:744`（`fs:checkConflicts`）与 `src/main/ipc.ts:760`（`fs:upload`）直接调用。
- IPC 契约：`src/shared/ipc.ts:44` 新增 `fsPickUploadFolders`；`src/shared/ipc.ts:291-303` 新增 `FsUploadCandidate` / `FsConflict` / `FsUploadResult`，`fsCheckConflicts` 的输入由名字数组改为候选数组，`fsUpload` 由返回 `null` 改为 `{ skipped }`。preload 在 `src/preload/index.ts:151-161` 新增 `pickUploadFolders`、`getPathForFile` 并更新签名；渲染层适配在 `src/renderer/src/api.ts:131-135`。
- 文件面板调用方：`src/renderer/src/files/FilesPane.tsx:453` 的 `startUpload` 区分文件/文件夹入口；`:473` 的 `startDropUpload` 先走真实路径、无路径 File 退回 `uploadBytes`；`:513` 的 `acceptUpload` 带候选做预检；`:527` 的 `runUpload` 在 settle 后清进度并用带路径的失败文案。
- 冲突弹框：`src/renderer/src/dialogs.tsx:395-431` 新增 `overwriteDisabled`，标题与 aria 名由「同名文件」改为「同名项」。
- 菜单与样式：`src/renderer/src/shell/Menu.tsx:19-62` 支持向上展开并按实测尺寸贴边；`src/renderer/src/styles/files.css:150-155` 新增 `.files__notice`。
- 既有 e2e 改为先点状态条菜单项 `files-upload-file`；`tests/e2e/security.spec.ts:59` 白名单加入新 preload 键。本地会话文件面板仍不显示上传入口（`tests/e2e/files-local.spec.ts:50-56` 断言）。
- 间接影响：`fsUploadBytes` 与新建空文件路径保持原行为；`RemoteFs` 未改，复用其 `listDir` / `mkdir` / `upload`。

## 实现核心

1. **本地树遍历与冲突判定都在主进程。** `src/main/fs/upload.ts:86` 用 `lstat` 判顶层项、`readdir(withFileTypes)` 递归，用现有 `RemoteFs.upload` 逐文件流式写入；`existing` 在同一批内实时更新，所以同批重名也能得到一致的重命名/合并结果。顶层 `overwrite` 只在同类时允许（`:172`），合并中子路径遇到类型不同/链接就记入 `skipped` 并继续（`:127-144`）；`annotateError`（`:65`）给失败补上目标相对路径。
2. **拖拽取路径，取不到才退回字节。** preload 用 `webUtils.getPathForFile(file)`（`src/preload/index.ts:153`）；`startDropUpload` 把有路径的 File 交给主进程流式上传，JS 构造的内存 File 保留原 `uploadBytes` 通道。路径选择新增 `fsPickUploadFolders` 的 `openDirectory + multiSelections`，并沿用 `CMDPOWER_TEST_UPLOAD_FOLDER_PATH` 测试注入缝（`src/main/ipc.ts:724`）。
3. **类型冲突同时对界面和执行兜底。** 预检返回 `{ name, mismatch }`；同一弹框只要有一项 `mismatch` 就禁用「覆盖」（`src/renderer/src/files/FilesPane.tsx:887` 传给 `ConflictDialog`），主进程在 `uploadLocalPaths` 执行覆盖前再次校验类型（`src/main/fs/upload.ts:172`）。跳过项以相对目标目录的路径返回，面板在 `src/renderer/src/files/FilesPane.tsx:734` 的提示区展示。
4. **进度与取消沿用单通道。** 一次 `fs:upload` 共用一个 transferId/AbortController，`onProgress(name, ...)` 的 `name` 是相对上传落点的路径（如 `incoming.txt/nested/deep.txt`）；每个文件/目录项开始前检查 `signal.aborted`，当前文件由 `RemoteFs.upload` 的 `AbortSignal` 中止，错误为 `E_SFTP_CANCELLED`。`runUpload` 在 settle 后 `setTransfer(null)` 修掉取消后的进度残留。

## 架构

```mermaid
flowchart LR
  subgraph R[渲染层]
    FP["FilesPane.tsx<br/>上传菜单 / 拖拽 / 冲突 / 跳过提示"]
    API["api.ts<br/>transferApi"]
    DLG["dialogs.tsx<br/>ConflictDialog"]
    MENU["Menu.tsx<br/>上方展开 / 实测尺寸"]
    ERR["error-text.ts<br/>上传错误文案"]
  end
  subgraph B[桥接]
    PRE["preload/index.ts<br/>getPathForFile / pickUploadFolders"]
    SH["shared/ipc.ts<br/>候选 / 冲突 / skipped 类型"]
    IPC["main/ipc.ts<br/>fsPickUploadFolders / fsCheckConflicts / fsUpload"]
  end
  subgraph M[主进程]
    UP["fs/upload.ts<br/>uploadLocalPaths / checkUploadConflicts"]
    SFTP["ssh/sftp.ts RemoteFs [未改]"]
  end
  FP --> API
  FP --> DLG
  FP --> MENU
  FP --> ERR
  API --> PRE
  PRE --> SH
  PRE --> IPC
  IPC --> UP
  UP --> SFTP
```

## 流程

```mermaid
sequenceDiagram
  participant UI as FilesPane
  participant API as transferApi
  participant Main as main/ipc.ts
  participant Up as fs/upload.ts
  participant Sftp as RemoteFs [未改]
  UI->>API: pickUploadFolders() 或 getPathForFile(file)
  API-->>UI: paths / 空串
  UI->>API: checkConflicts(candidates)
  API->>Main: fs:checkConflicts
  Main->>Up: checkUploadConflicts
  Up-->>UI: conflicts[{name, mismatch}]
  UI->>UI: ConflictDialog（mismatch 时禁用覆盖）
  UI->>API: upload(localPaths, conflict)
  API->>Main: fs:upload
  Main->>Up: uploadLocalPaths
  Up->>Sftp: mkdir / upload(逐文件)
  Sftp-->>Up: onProgress
  Up-->>Main: { skipped }
  Main-->>UI: { skipped }
  UI->>UI: 刷新目标目录 + 跳过提示
```

## 风险与未验证项

- **真实资源管理器拖入文件夹未自动化验证。** 路径字节都由 `webUtils.getPathForFile` 取得；e2e 覆盖了真实选择器入口与合成 `File` 的字节退路，但没有模拟 OS 级文件夹拖放。需要在 Windows 资源管理器实际拖一个含空目录/目录 junction 的文件夹做一次人工验收。
- **全量 e2e 不是全绿。** `pnpm exec playwright test` 结果：133 passed / 4 skipped / 3 failed。`theme-files-tools.spec.ts:71` 与 `theme.spec.ts:137` 单跑通过（悬停样式断言）；`hints.spec.ts:459` 在 HEAD 与基线 `d8c2f3c`（临时 worktree）同样失败于候选浮层未出现，为既有环境/基线问题，本次未修。
- **预检到执行之间的竞态**：执行时用当时的远端列表重新判定；若同名项在预检后变成不同类型，`fs:upload` 返回 `E_UPLOAD_TYPE_CONFLICT` 而不是覆盖。`fsUploadBytes`（内存退路）仍保留原有字节写入逻辑，但 UI 预检同样会对远端非普通文件禁用覆盖。
- **大目录逐文件顺序上传**较慢，无并行/压缩/大小上限；不保留本地权限位与时间戳。取消/失败保留已写入的远端部分，不回滚。
- 在 Windows 上 junction 的跳过路径有单测、集成测试与 `connect.spec.ts` 的 e2e 断言；其他平台仅由单测覆盖目录 symlink。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm typecheck` | 通过（exit 0） |
| `pnpm lint` | 通过（exit 0） |
| `pnpm test` | 通过：62 files / 748 tests |
| `pnpm exec electron-vite build` | 通过（exit 0） |
| `pnpm exec playwright test tests/e2e/connect.spec.ts` | 通过：1 passed（含右键/状态条文件夹入口、层级与空目录、junction 跳过提示、类型不同弹框禁用覆盖并重命名） |
| `pnpm exec playwright test tests/e2e/files-local.spec.ts tests/e2e/security.spec.ts tests/e2e/theme-overlays.spec.ts` | 通过：6 passed |
| `pnpm exec playwright test` | 133 passed / 4 skipped / 3 failed；两个 hover 用例单独重跑通过，`hints.spec.ts:459` 在基线 `d8c2f3c` worktree 复现同一失败 |
| 新增测试 | 单测 `tests/unit/upload-local.test.ts`（11 tests）、集成 `tests/integration/upload-folder.test.ts`（真实 RemoteFs + VirtualFs，1 test） |
