# 跨启动保留已下载待安装更新（工单 06）

| 项 | 值 |
|---|---|
| 日期 | 2026-12-23 |
| 规模 | N |
| 改动文件 | 修改：`src/main/updates/service.ts`、`src/main/updates/backend.ts`、`src/main/updates/electron-backend.ts`、`src/main/updates/fake-backend.ts`、`src/main/index.ts`、`tests/unit/update-service.test.ts`、`tests/unit/update-safety.test.ts`、`tests/unit/electron-update-backend.test.ts`、`tests/unit/fake-update-backend.test.ts`；新增：`src/main/updates/pending-store.ts`、`tests/unit/pending-update-store.test.ts`、`tests/unit/update-pending.test.ts`、`tests/e2e/updates-pending.spec.ts` |
| 验证 | 已通过：`pnpm test`（57 files / 694 tests）、`pnpm typecheck`、`pnpm lint`、`pnpm exec electron-vite build`、相关 E2E（19 passed）；未覆盖：真实 GitHub 下载、真实 NSIS 静默安装与自启、真实 electron-updater 跨启动缓存校验 |

## 改了什么

下载完成事件现在携带版本与 `downloadedFile`：主进程立刻把待安装记录（版本 + 安装包路径）同步写到 userData 下独立的 `pending-update.json`。之后无论取消倒计时、关闭自动更新、安全框选稍后还是普通退出，记录都保留；下一次成功检查若更新源仍提供同一更高版本且安装包存在且非空，就直接进入 `ready`（关于页与提示显示已下载待安装），否则清理无效记录。跨启动 `ready` 首次「重启并安装」不再直接 `quitAndInstall`：先调用一次 `downloadUpdate()` 让 electron-updater 校验并复用本机缓存，等 `update-downloaded` 后再按安全确认、倒计时流程安装；安全确认后的 hydration 直接安装、不倒计时。安装调用不删记录，新版本启动后的成功检查按 `app.getVersion()` 清理旧记录。

## 影响面

- 直接调用方：`src/main/index.ts:98`–`:112` 为 mock 后端注入 `join(userData, 'fake-update-cache')`，并把 `PendingUpdateStore(userData)` 与 `app.getVersion()` 交给 `UpdateService`。
- 后端契约：`src/main/updates/backend.ts:9`–`:11` 的 `UpdateDownloadedListener` 从 `version` 文本改为 `{ version, downloadedFile }`；`src/main/updates/electron-backend.ts:27`–`:30` 透传 `update-downloaded` 事件的 `downloadedFile`；假后端任何下载或缓存命中也都上报真实占位文件路径。
- 间接影响：`UpdateService` 的 `check()`、`installReady()`、`confirmSafety()`、`retry()`、关闭自动更新与 `dispose()` 路径仍由既有 IPC/preload/renderer 调用，接口名未变；03–05 的 toast、安全框、通知策略不需要改，`ready` 已受 dismissed/每版本一次通知规则约束。
- 未确认的调用方：全仓检索 `onDownloaded`、`pendingStore`、`PendingUpdateStore`、`downloadedVersion` 仅命中上述源码、测试与本文档。

## 实现核心

1. **记录读写独立成小模块**（`src/main/updates/pending-store.ts:24`–`:80`）。`PendingUpdateStore` 用临时文件 + rename 原子写 `pending-update.json`，所有读写/清理失败都被吞掉；读到损坏、空文件或字段不完整的 JSON 时直接删除，没有记录时返回 `null`。`UpdateService` 仍通过 `PendingUpdateStoreLike` 注入，Node 单测不需要 Electron。
2. **检查时校验记录，失败不误删**（`src/main/updates/service.ts:325`–`:377`）。成功检查后只有在 offered 版本是稳定版、高于注入的当前版本、与记录规范化版本一致且安装包 `statSync` 为非空文件时才进入 `ready`；版本过期/相同、文件缺失/为空、版本不同或无更新都会 `clear()` 记录并回到 `available`/`up-to-date`。检查抛错直接进 `error(check)`，不碰记录。`ready` 时 `check()` 直接忽略（`:124`），定时检查原本就跳过 pending；自动更新关闭时重启不排检查，手动 `check()` 仍能恢复 `ready`。
3. **进程内/跨启动 ready 用版本标记区分**（`src/main/updates/service.ts:100`、`:197`–`:217`、`:144`–`:160`）。只有本进程收到过下载完成才把 `downloadedVersion` 置为该版本；跨启动恢复的 `ready` 没有标记，`installReady()` 无风险时改为进入 `downloading` 并调用 `downloadUpdate()`，让后端校验/复用缓存（缺失时此次点击已授权重下），完成事件回来后才按 `installAuthorized`/`safetyConfirmed`/blockers/倒计时走原 `finishDownload` 逻辑。有风险先走 `safety(next=install)`，`confirmSafety()` 后同样必须先 hydration，完成事件后因 `safetyConfirmed` 直接 `installNow`、不倒计时不再次确认。
4. **写入与状态转移只发生一次**（`src/main/updates/service.ts:402`–`:497`）。`finishDownload` 在 guard（token、phase、version）通过后同步 `persistPending`，再转移状态；直接安装路径也先写盘，写失败被捕获不阻断。事件与 Promise resolve 重复报完成时第二次被 guard 吞掉；若 Promise 先 resolve、完成事件后到，则只在已推进的同版本状态上补写一次记录，不重复转移状态。已有相同记录时跳过写入（hydration 的 cache-hit 不重写）；下载失败清理旧记录，安装失败保留记录供重试。
5. **假后端模拟缓存命中**（`src/main/updates/fake-backend.ts:77`–`:165`）。下载成功先在 cacheDir 写入非空占位安装包再上报路径与 `download-done`；第二次进程调用 `downloadUpdate()` 时若该版本占位文件仍有效，只记 `cache-hit` 并 emit `update-downloaded`，不重复写 `download-start`/`progress`/`download-done`。占位文件为空或版本变化视为缺失，重新走完整下载并覆盖。

## 架构图

```mermaid
flowchart LR
  Index["src/main/index.ts<br/>userData + app.getVersion()"] --> Service["UpdateService<br/>updates/service.ts"]
  Service --> Store["PendingUpdateStore<br/>updates/pending-store.ts"]
  Service --> Backend["UpdateBackend<br/>updates/backend.ts"]
  Backend --> Electron["electron-backend.ts<br/>downloadedFile"]
  Backend --> Fake["fake-backend.ts<br/>占位安装包 + cache-hit"]
  Store --> PendingFile["userData/pending-update.json"]
  Fake --> CacheFile["userData/fake-update-cache/*.exe"]
```

## 流程

```mermaid
flowchart TD
  D["downloading"] -->|"update-downloaded / resolve 经 guard"| P["persistPending：同步写记录（失败吞掉）"]
  P --> I{"installAuthorized?"}
  I -->|"否"| R["ready（记录保留）"]
  I -->|"是且 safetyConfirmed"| N["installNow"]
  I -->|"是且 !safetyConfirmed"| B{"有 blockers?"}
  B -->|"是"| SI["safety(next=install)"]
  B -->|"否"| C["countdown"]
  C -->|"cancelCountdown / 关自动更新"| R
  U["新启动成功检查"] --> V{"记录有效且与 offered 同版本?"}
  V -->|"是"| R
  V -->|"否"| Clean["clear 记录"] --> AV["available / up-to-date"]
  R -->|"installReady 有风险"| SI
  R -->|"installReady 无风险"| H{"hasDownloadedInProcess(version)?"}
  H -->|"是（进程内）"| C
  H -->|"否（跨启动）"| DL["downloading：再次调用 downloadUpdate()"]
  DL -->|"cache-hit / 重下完成事件"| P
  SI -->|"confirmSafety"| H2{"hasDownloadedInProcess?"}
  H2 -->|"是"| N
  H2 -->|"否"| DL2["downloading：校验缓存（safetyConfirmed）"] -->|"完成事件"| N
  N -->|"quitAndInstall(true,true)，记录仍保留"| Done["新版本启动后用 currentVersion 清理记录"]
```

## 时序

```mermaid
sequenceDiagram
  participant S as UpdateService
  participant B as UpdateBackend（fake/electron）
  participant F as PendingUpdateStore
  participant O as onState/Notifier/渲染层
  Note over S: 进程 A：确认→下载
  S->>B: downloadUpdate()
  B-->>S: onDownloaded({version, downloadedFile})
  S->>F: read() / write({version, downloadedFile})
  S->>O: state=countdown → 用户取消 → state=ready（记录保留）
  Note over S: 普通退出 dispose，不调用 quitAndInstall
  Note over S: 进程 B：启动首次成功检查
  S->>B: checkForUpdates() → available(same version)
  S->>F: read()，statSync 校验安装包非空
  S->>O: state=ready（toast/关于页显示已下载待安装）
  S->>B: installReady() → downloadUpdate()（hydrate）
  B-->>S: cache-hit → onDownloaded({version, downloadedFile})
  Note over S: 记录已相同 → 跳过重写；downloadedVersion=version
  S->>O: countdown → 用户不再操作 → installing
  S->>B: quitAndInstall(true, true)（记录保留）
```

## 风险与未验证项

- 没有执行真实 GitHub Releases 下载、真实 NSIS 静默安装与自启；「安装成功后新版本启动清理记录」只在单测里用注入 `currentVersion` + 假后端模拟，未在真实安装环境验证。真实 `electron-updater` 跨启动 `downloadUpdate()` 是否按 `DownloadedUpdateHelper.validateDownloadedPath` 复用缓存只依据对 6.8.11 源码的核对与适配器单测，未做真实网络/安装包校验。
- 待安装记录只校验版本与安装包存在且非空，不保存哈希；损坏但非空的安装包仍会先显示 `ready`，首次点击时依赖 electron-updater 重新校验并可能重下（fake 后端只用空/非空模拟缓存有效性）。
- `installReady()` 的 hydration 复用 `downloading` 状态展示进度；此时关闭自动更新会按 04 语义撤销尚未开始的自动安装（完成后回 `ready`、记录保留），已在单测覆盖但未新增对应的 E2E 安全框路径（安全确认 hydration 由单测覆盖）。
- 未重新执行 `pnpm build` 的 NSIS 打包验证；按工单要求验证了 `electron-vite build`、全量单测、typecheck、lint 与相关 E2E。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm test` | exit 0：57 files / 694 tests passed（stderr 仍有既有 node-pty `AttachConsole failed` 噪声） |
| `pnpm typecheck` | exit 0 |
| `pnpm lint` | exit 0 |
| `pnpm exec electron-vite build` | exit 0 |
| `pnpm exec playwright test tests/e2e/updates-pending.spec.ts tests/e2e/updates-install.spec.ts tests/e2e/updates-safety.spec.ts tests/e2e/updates-check.spec.ts tests/e2e/settings-about.spec.ts tests/e2e/settings-nav.spec.ts` | exit 0：19 passed（2.6m），其中 `updates-pending.spec.ts` 新增 2 条通过 |
| `git diff --check` | exit 0 |

新增/扩展单测：`pending-update-store.test.ts` 3 条（读写、损坏/缺失/空文件/字段不完整、写失败不抛出与清理）；`update-pending.test.ts` 17 条（下载完成持久化与事件/Promise 去重、Promise 先 resolve 的迟到事件、写失败不阻断、启动恢复 ready、关闭自动更新后手动发现 ready、版本过期/相同/缺失/为空/不同版本/无更新清理、检查失败保留记录、首次安装 hydration 等事件才安装、进程内 ready 不重下、缓存缺失重下并更新记录、safety 确认后 hydration 直接安装、hydration 中关闭自动更新、hydration 失败清理与重试、取消/关开关/稍后/普通退出保留、安装失败保留与重试、安装后新版本清理、下载失败不留坏记录、与假后端联用 cache-hit）；`fake-update-backend.test.ts` 扩至 10 条（占位文件路径、跨实例 cache-hit、空缓存/版本变化重下）；`electron-update-backend.test.ts` 断言传入 `downloadedFile`。E2E `updates-pending.spec.ts` 2 条：确认→下载→取消→普通退出无 install→同 userData 重启提示/关于页显示已下载待安装→点一次重启并安装（重启前后 `download-start` 仅 1 次、`cache-hit` 1 次、`install` 1 次、记录在安装调用时保留）；自动更新关闭重启不自动检查、无提示、手动检查发现 ready 并一次点击走缓存命中安装。
