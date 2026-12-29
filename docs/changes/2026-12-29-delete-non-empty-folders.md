# 文件面板递归删除非空目录

| 项 | 值 |
|---|---|
| 日期 | 2026-12-29 |
| 规模 | N（新增主进程删除器与跨层测试，改 9 个源码/样式文件） |
| 改动文件 | 新增 `src/main/fs/remove.ts`、`tests/unit/remove.test.ts`；修改 `src/main/ipc.ts`、`src/main/localfs/index.ts`、`src/main/ssh/sftp.ts`、`src/renderer/src/App.tsx`、`src/renderer/src/files/FilesPane.tsx`、`src/renderer/src/shell/Menu.tsx`、`src/renderer/src/styles/{files,rail}.css`、`tests/unit/localfs.test.ts`、`tests/integration/sftp.test.ts`、`tests/e2e/{connect,files-local,panel-binding,panel-refresh,panel-resize,tabs,theme-overlays}.spec.ts`；同步 `openspec/specs/{file-panel,remote-file-panel}/spec.md`、`GLOSSARY.md`、`README.md` |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`pnpm test`（63 files / 760 tests）、`pnpm exec electron-vite build`、最终定向 Playwright（27 passed）；未跑全量 e2e，完整主题文件中有两条与本改动无关的 hover 用例不稳定，各自隔离重跑通过（见风险） |

## 改了什么

本地与 SSH 文件面板现在可以经确认永久递归删除非空目录：删除目录的全部后代（含隐藏项、空子目录），符号链接或 Windows 目录联接只删除链接条目本身，不进入目标。确认框按类型显示「删除目录 / 删除文件」并明确路径、所有内容与不可撤销；删除中显示「正在删除…」并锁定该面板的新建、重命名、删除、上传和拖入；成功后提示并刷新父目录，失败立即停止、保留已删部分与剩余项，并给出实际失败路径。

## 影响面

- 渲染层：`FilesPane.tsx:555` 的 `removeTarget` 仍经现有 `FileSource.remove(path, kind)` 发起；`source.ts` / `source-local.ts` / preload / shared IPC 类型未改，`kind: 'dir'` 在主进程从单次 `rmdir` 升级为递归。
- 本地主进程：`localfs/index.ts:184` 的 `remove` 现在对真实目录调用共用 `removeTree`；`localfs/index.ts:104` 的 `isFilesystemRoot` 处理 Windows 扩展前缀，实际目录再核对 `realpath`。`kind: 'file'` 仍只 `unlink` 单个条目。
- SFTP：`sftp.ts:152` 新增不跟随链接的 `lstat`；`sftp.ts:190` 以 `removeTree` 取代旧 `removeDir`，原调用方只有 `ipc.ts:718` 的 `fsRemove`。
- IPC 失败：`ipc.ts:245` 的 `removalFailure` 解包 `RemovePathError`，失败结果首次为删除附带 `path`；本地仍映射 `E_LOCALFS_*`，远端仍映射 `E_SFTP_*`，界面文案仍由既有错误码表决定。
- 面板生命周期：`App.tsx:467` 让本地面板退出活动态后仍隐藏挂载；避免删除中切到 SSH 再切回时丢失 busy 锁与浏览状态。这也保留本地隐藏面板的已读目录和页面内状态。
- 通用菜单：`shell/Menu.tsx:86` 支持 `MenuItem.disabled`，键盘上下移动跳过禁用项；删除中的修改与上传菜单项使用它。样式见 `styles/rail.css:532`。
- 测试接线：`ipc.ts:269` 新增只由 `CMDPOWER_TEST_REMOVE_DELAY_MS` 启用的可观察延迟，生产默认无延迟；受影响 e2e 改为按活动面板读取头部按钮，避免隐藏本地面板造成歧义。

## 实现核心

1. **一个深度优先删除器，两端各自适配。** `fs/remove.ts:48` 的 `removeTree` 只依赖 `lstat / list / unlink / rmdir`。`lstat` 判定为 `dir` 才列子项并逐项递归，其余类型直接 `unlink`，最后 `rmdir` 空目录；所以最终条目为链接/联接/特殊项时不会进入目标。每个操作由 `at` 包成 `RemovePathError(path, cause)`（`fs/remove.ts:17`），顺序 `await` 保证首次失败即停并保留下层错误码。
2. **本地与 SFTP 都核实真实目标，且只对真实目录递归。** `localfs/index.ts:82` 的适配先用 `entryType` 把 symlink/Dirent 链接归为 `other`；`remove` 先核对调用方 `kind` 与实际类型，再检查词法根与 `realpath` 根。`sftp.ts:190` 同样先 `lstat` 确认目录、拒绝 POSIX 根与真实 `realpath === '/'`，再交给共享删除器。这样既防直接传文件系统根/别名，也不会把链接当目录跟随。
3. **失败定位贯穿主进程到界面。** `ipc.ts:245` 取 `RemovePathError.path` 与 `cause`，保留原有本地/SFTP 错误码并附上真正出错的条目路径；顶层类型/路径失败回退到目标路径。`FilesPane.tsx:566` 通过既有 `ApiError.path` 拼出「删除失败：错误码文案：失败路径」。
4. **界面用锁、清理和校准处理异步边界。** `FilesPane.tsx:555` 用 `removingRef` 防重复触发、`removing` 驱动忙碌状态与禁用。完成或失败后无论数据源令牌是否已变，都清理目标及后代的选中/展开/已读缓存并显示结果；当前令牌直接重载父目录，令牌已变则递增 `reloadNonce`（`:239` 的 effect 依赖它）在可见数据源上校准。`App.tsx:640` 隐藏本地面板保留实例，覆盖切到 SSH 时组件原本会卸载的路径。

## 架构

```mermaid
flowchart LR
  subgraph R["渲染层（改）"]
    FP["FilesPane.tsx<br/>removeTarget / 状态清理"]
    APP["App.tsx<br/>本地隐藏挂载"]
    MENU["shell/Menu.tsx<br/>MenuItem.disabled"]
  end
  subgraph B["桥接"]
    SRC["source.ts / source-local.ts [未改]"]
    IPC["main/ipc.ts<br/>fsRemove / localFsRemove / removalFailure"]
  end
  subgraph M["主进程（改）"]
    RM["fs/remove.ts（新增）<br/>removeTree / RemovePathError"]
    LF["localfs/index.ts<br/>localRemoveFs / remove / isFilesystemRoot"]
    SF["ssh/sftp.ts<br/>lstat / removeTree"]
  end
  FP --> SRC
  APP -. 保留实例 .-> FP
  MENU -. 禁用项 .-> FP
  SRC --> IPC
  IPC --> RM
  IPC --> LF
  IPC --> SF
  LF --> RM
  SF --> RM
```

## 流程

```mermaid
sequenceDiagram
  participant UI as FilesPane.removeTarget
  participant IPC as main/ipc.ts
  participant LF as localfs 或 RemoteFs
  participant RM as fs/remove.ts
  participant FS as 本地文件系统或 SFTP
  UI->>UI: 确认后 removingRef=true，禁用修改入口
  UI->>IPC: source.remove(path, 'dir') [桥形状未改]
  IPC->>LF: 核实目标类型、根保护（本地 realpath / SFTP realpath）
  LF->>RM: removeTree(adapter, path)
  loop 深度优先，每个条目先 lstat
    alt 非真实目录
      RM->>FS: unlink（链接只删自身）
    else 真实目录
      RM->>FS: list 子项
      RM->>RM: 顺序递归子项
      RM->>FS: rmdir 当前空目录
    end
  end
  alt 全部成功
    RM-->>UI: ok
    UI->>UI: 清目标及后代状态、刷新父目录、显示已删除提示
  else 任一步失败
    RM-->>IPC: RemovePathError(path, cause)
    IPC-->>UI: ok=false，保留 code 并附 path
    UI->>UI: 停后续删除、保留剩余项、清缓存并刷新、显示失败路径
  end
  UI->>UI: finally：removingRef=false，解除禁用；令牌已变则 reloadNonce 校准
```

## 风险与未验证项

- **TOCTOU 残余**：路径式删除能保证最终条目是链接时不跟随，但其他进程若在 `lstat` 与随后列目录/删除之间把真实目录替换为指向范围外的链接，后续按路径操作仍可能穿过这个中间链接；句柄级安全遍历需要额外平台能力，本次按已确认方案不做，已在设计文档列为残余风险。
- **远端链接只由单测与类型映射覆盖**：测试 SFTP 夹具不模拟符号链接，因此没有真实 SFTP symlink 集成用例；`RemoteFs` 用 `lstat` 返回的 mode 分类型，`typeOf` 把 `symlink/other` 映射为 `other` 走 `unlink`，共用删除器另有 `other` 不列目录、不跟随的单测。本地目录联接在 Windows 真实文件系统与 e2e 中已验证，链接目标保留。
- **平台**：只在 Windows 实机运行；POSIX 下指向根的符号链接别名分支依赖 `realpath` 代码路径，无本机自动化证据。SFTP 权限失败用测试 VFS 的 `PERMISSION_DENIED` 覆盖，真实 SSH 服务器与不同服务端的非空/错误码行为未实测。
- **只读属性与竞态失败**：不修改只读属性或 ACL，不清理 Windows 只读项；删除期间外部进程新增条目可能在最后 `rmdir` 失败。两种情况均失败即停，已删部分不恢复，不提供取消/撤销/逐项进度。
- **测试边界**：最终 27 条定向 e2e 全部通过；未跑全量 e2e。完整 `theme-overlays.spec.ts` 本次运行有两条与本改动无关的 hover 断言不稳定（`设置弹框`、`浅色下主机`），两条均单独重跑通过；最终定向命令排除了这两条，其余两条主题用例通过。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm typecheck` | 通过，exit 0 |
| `pnpm lint` | 通过，exit 0 |
| `pnpm test` | 通过：63 files / 760 tests |
| `pnpm exec electron-vite build` | 通过：main / preload / renderer 构建成功 |
| `pnpm exec playwright test tests/e2e/connect.spec.ts tests/e2e/files-local.spec.ts tests/e2e/panel-binding.spec.ts tests/e2e/panel-refresh.spec.ts tests/e2e/panel-resize.spec.ts tests/e2e/tabs.spec.ts tests/e2e/local-terminal.spec.ts tests/e2e/files-search.spec.ts tests/e2e/theme-files-tools.spec.ts tests/e2e/dialog-shell.spec.ts tests/e2e/tree-guides.spec.ts tests/e2e/transfer-close.spec.ts tests/e2e/theme-overlays.spec.ts --grep-invert "设置弹框：外观与输入提示控件\|浅色下主机、密码、服务器指纹"` | 通过：27 passed（2.7m） |
| 新增主进程测试 | `tests/unit/remove.test.ts`（3）、`tests/unit/localfs.test.ts` 删除与根判定用例、`tests/integration/sftp.test.ts` 三类 `removeTree` 用例；先观察红灯再实现 |
| 新增/改 e2e 证据 | 远端非空目录含隐藏项、空目录与深层项被删且其他条目保留；嵌套权限失败带实际路径并保留已删/剩余文件；本地非空目录与目录联接目标保留；删除中 busy/禁用；删除中切 SSH 再切回仍锁定并在完成刷新 |
| 独立审查 | 一轮只读审查发现旧 token 丢清理/提示、根别名、本地切标签卸载丢锁；已全部修复并复核无新阻断，TOCTOU 与别名自动化缺口保留为已知风险 |
