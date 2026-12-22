# 会话栏收起态品牌标与文件预览、编辑、保存

| 项 | 值 |
|---|---|
| 日期 | 2026-12-22 |
| 规模 | N（新增跨主进程、桥接、本地 / SSH 与渲染层的文件文档能力） |
| 改动文件 | `src/main/fs/document.ts`（新增）、`src/main/ipc.ts`、`src/main/localfs/index.ts`、`src/main/ssh/sftp.ts`、`src/preload/index.ts`、`src/shared/ipc.ts`、`src/renderer/src/api.ts`、`src/renderer/src/files/FileDialog.tsx`（新增）、`src/renderer/src/files/FilesPane.tsx`、`src/renderer/src/files/TreeView.tsx`、`src/renderer/src/files/source.ts`、`src/renderer/src/files/source-local.ts`、`src/renderer/src/shell/BrandMark.tsx`、`src/renderer/src/shell/rail/Rail.tsx`、`src/renderer/src/DialogShell.tsx`、`src/renderer/src/error-text.ts`、`src/renderer/src/styles/file-dialog.css`（新增）、`src/renderer/src/styles/rail.css`、`src/renderer/src/styles/dialogs.css`、`src/renderer/src/main.tsx`、`src/renderer/index.html`、`src/main/index.ts`、4 份 OpenSpec 基线、5 个测试与夹具文件、Birdview 活动记录 |
| 验证 | 最终验证证据见下表；未在非 Windows 系统或真实 Linux 主机上验证 |

## 改了什么

1. 会话栏整栏收起为 56px 时，在顶部 52px 品牌区显示不带可见 `cmdpower` 字样的现有彩色玻璃品牌标；展开态与只折叠分组时仍保留完整品牌锁版，水印原有渲染不变。
2. 文件面板中出现新的共享文件弹框：本地与 SSH 都可在目录树双击普通文件，默认只读预览；UTF-8 文本可显式进入编辑并覆盖保存原路径，常见光栅图片只读。文本保留 BOM 与 CRLF / LF，限制 1 MiB；图片限制 10 MiB；空文件、超限、非 UTF-8、PDF、损坏图片与读取 / 保存失败均有明确界面反馈。
3. 保存失败保留草稿，有未保存改动时离开编辑先确认；保存进行中真正禁用保存、返回预览与头部关闭键，并忽略 Esc；保存成功后回只读预览显示「已保存」，刷新父目录大小与 git 标记，不改变选中项、展开集合或跟随状态。

## 影响面

- 渲染层入口：`FilesPane.tsx:715` 把 TreeView 的 `onOpenFile` 接到 `openFile` 状态，`FilesPane.tsx:821` 挂载 `FileDialog`；`FileDialog.tsx:108` 调用打开时锁定的 `FileSource.saveText`，`FilesPane.tsx:827` 的 `onSaved` 刷新父目录与 git。
- 目录树：`TreeView.tsx:153` 仅对普通文件绑定双击打开；目录仍由单击展开 / 折叠，`SearchResults.tsx` 未改，因此搜索结果行不触发文件弹框。
- 桥接：新增四个 IPC 通道（`src/shared/ipc.ts` 的 `fsReadDocument` / `fsSaveText` / `localFsReadDocument` / `localFsSaveText`），`preload/index.ts` 只增白名单方法，`api.ts` 与 `FileSource` 分流本地 / 远端。精确白名单与错误码由 `tests/e2e/security.spec.ts` 继续约束。
- 主进程：`ipc.ts:554`、`:570` 处理远端文档，`:787`、`:798` 处理本地文档，统一进入 `documentFailure`（`ipc.ts:215`）；本地实现 `localfs/index.ts:124`、`:133`，远端新增 `sftp.ts:159` 的 `readBytes`。现有上传下载、新建空文件、重命名、目录搜索等调用路径未改语义。
- 共享弹框：`DialogShell.tsx:15` 只新增可选 `closeDisabled`，并在 `:93` 传给头部关闭键；既有调用方不传时行为不变。`error-text.ts:11-27` 只新增错误码到中文文案的映射，旧错误码测试保持通过。
- 数据与配置：没有新设置字段或数据目录文件；正文只在弹框内存，图片 Blob URL 关闭时撤销。OpenSpec 中 `workbench-shell`、`session-rail`、`file-panel`、`remote-file-panel` 已同步；未确认的调用方：未发现（通过 grep `readDocument` / `saveText` / `closeDisabled` 和对新增错误的调用范围核对）。

## 实现核心

1. **主进程收口编码与大小规则。** `decodeDocument`（`document.ts:62`）先按大小与真实字节识别 PNG / JPEG / GIF / WebP / BMP 签名，再严格按 UTF-8 解码；只有无 NUL、非 PDF 签名且不超过 1 MiB 的文本会成为可编辑文档。`encodeTextDocument`（`document.ts:94`）按原始 BOM 与换行风格还原并再次检查字节上限；超限或非法格式以稳定 `E_DOCUMENT_*` 返回而不是截断。本地与远端只负责取 / 写字节，避免两套规则漂移。
2. **弹框是一份有退出守卫的文档会话。** `FileDialog.tsx:18` 持有文档、正文草稿与模式；打开时在 `sourceRef` 锁定数据源，不让断线前后的不同会话接收同一草稿。脏判断是草稿与最近加载 / 成功保存正文的严格比较；关闭与返回预览都经 `requestClose`（`:72`）/ `requestPreview`（`:86`）进入同一确认；保存进行中由 `closeDisabled={saving}`（`:179`）与按钮禁用共同锁住。
3. **品牌标复用而不复制资产。** `BrandMark.tsx:11` 增加可选 `crop` 与 `idPrefix`，默认调用方式仍输出 512×512 水印与既有 SVG id；`Rail.tsx:78` 仅在整栏收起时把紧凑视窗、独立 `rail-brand-mark-*` id 的实例放到顶部。不新增位图、主题分支或设置项。

## 架构图

只列本次涉及的文件 / 符号；实线是运行时或模块依赖，未改节点不列入。

```mermaid
flowchart LR
  subgraph renderer["renderer"]
    Rail["rail/Rail.tsx"] --> BrandMark["BrandMark.tsx"]
    TreeView["files/TreeView.tsx"] --> FilesPane["files/FilesPane.tsx"]
    FilesPane --> FileDialog["files/FileDialog.tsx（新）"]
    FileDialog --> DialogShell["DialogShell.tsx"]
    FileDialog --> FileSource["FileSource（source.ts / source-local.ts）"]
    FileSource --> Api["api.ts"]
  end
  subgraph bridge["bridge"]
    Preload["preload/index.ts"]
    Contracts["shared/ipc.ts"]
  end
  subgraph main["main"]
    Ipc["main/ipc.ts"]
    Document["fs/document.ts（新）"]
    LocalFs["localfs/index.ts"]
    Sftp["ssh/sftp.ts"]
  end
  Api --> Preload
  Preload --> Contracts
  Preload --> Ipc
  Ipc --> Document
  Ipc --> LocalFs
  Ipc --> Sftp
```

## 流程

```mermaid
flowchart TD
  dbl["TreeView 双击普通文件"] --> open["FilesPane 打开 FileDialog"]
  open --> load{"decodeDocument"}
  load -->|文本| preview["只读预览"]
  load -->|图片| img["Blob URL 只读图片"]
  load -->|失败| err["可读错误 + 重试/关闭"]
  preview -->|编辑| edit["编辑草稿"]
  edit -->|保存| save["encodeTextDocument → IPC → 覆盖写回"]
  edit -->|保存中| lock["保存 / 关闭 / 返回预览禁用"]
  save -->|成功| done["更新基线、回预览、已保存、刷新父目录与 git"]
  save -->|失败| keep["保留草稿 + 可重试错误"]
  edit -->|脏时关闭或返回预览| confirm["放弃未保存的修改？"]
  confirm -->|放弃修改| discard["关闭或回预览"]
  confirm -->|继续编辑| edit
```

## 时序图

```mermaid
sequenceDiagram
  participant U as 用户
  participant FD as FileDialog
  participant FS as FileSource
  participant IPC as main/ipc.ts
  participant Doc as fs/document.ts
  participant IO as localfs / sftp
  U->>FD: 双击普通文件
  FD->>FS: readDocument(path)
  FS->>IPC: 本地或远端读取请求
  IPC->>IO: 普通文件校验与读取字节
  IO-->>IPC: bytes
  IPC->>Doc: decodeDocument(bytes)
  alt 文本或受支持图片
    Doc-->>FD: FileDocumentDto
  else 不支持、超限或失败
    Doc-->>IPC: FileDocumentError
    IPC-->>FD: IpcResult 失败
  end
  U->>FD: 编辑后保存
  FD->>FS: saveText(path, text, format)
  FS->>IPC: 远端或本地保存请求
  IPC->>Doc: encodeTextDocument(text, format)
  alt 写入成功
    IO-->>IPC: 写完成
    IPC-->>FD: ok
    FD->>FD: 更新基线、回预览、刷新父目录
  else 写入失败
    IPC-->>FD: IpcResult 失败
    FD->>FD: 保留草稿与错误
  end
```

## 风险与未验证项

- 只在当前 Windows 机器的 Electron / Chromium 上通过真实 UI 验证；真实 Linux 主机用例（`real-target.spec.ts`）按仓库条件跳过，未在其它操作系统或真实远端验证。
- 远端保存沿用 SFTP 直接覆盖写，不承诺网络中断时原文件的原子替换；失败会保留界面草稿，但目标文件可能处于不完整状态。未实现外部修改监听 / 合并，应用退出也不拦截未保存草稿——均与规格的范围一致。
- 图片类型按真实魔数识别，损坏图片由浏览器解码失败进入错误态；端到端只实测 PNG 与损坏 PNG，JPEG / GIF / WebP / BMP 的浏览器解码未逐一实测。文本与图片大小上限的拒绝路径已实测；本地符号链接替换目标被 `lstat` 拒绝的竞态路径未用真实符号链接端到端覆盖。
- 远端读取中关闭后晚到结果已用延迟夹具验证；连接断开后 `E_DOCUMENT_NO_SESSION` 的保存失败分支由实现与错误码映射覆盖，没有额外做断线重连的完整端到端时序。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm typecheck` | 通过 |
| `pnpm lint` | 通过 |
| `pnpm test` | 45 个测试文件、586 条通过 |
| `pnpm test:e2e -- tests/e2e/file-preview-editor.spec.ts tests/e2e/security.spec.ts` | 10 条通过（含本地 / SSH 预览、编辑、保存、BOM+CRLF、失败恢复、脏保护、读取中关闭、晚到结果、空态、图片及安全白名单） |
| `pnpm exec playwright test tests/e2e/rail.spec.ts tests/e2e/theme-rail-status.spec.ts tests/e2e/dialog-shell.spec.ts -g "整栏收起时在顶部显示无字品牌标\|收起态无字品牌标在浅色\|共享弹框外壳\|长主机列表"` | 4 条通过（品牌标布局、只折叠分组、快捷键、重启、浅色保持原色、共享外壳回归） |
| `pnpm test:e2e` | 最终全量：101 passed / 1 failed / 4 skipped；唯一失败为设置弹框关闭键悬停断言，单独重跑通过。首次全量 100 passed / 2 failed / 4 skipped，两条失败为未改动的终端提示用例，单独重跑均通过；本次新增的 10 条文件 / 安全与 4 条品牌 / 外壳相关用例在全量中均通过 |

视觉人工核对：1280×800 深 / 浅主题下收起态品牌标、文件只读预览、编辑脏态与浅色编辑态；960×640 最小窗口的布局回归由 `file-preview-editor.spec.ts` 的「浅色主题与最小窗口」用例自动断言。
