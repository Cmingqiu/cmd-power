# 确认后下载、倒计时安装与中断处理（工单 04）

| 项 | 值 |
|---|---|
| 日期 | 2026-12-23 |
| 规模 | N |
| 改动文件 | 修改：`src/main/updates/backend.ts`、`service.ts`、`electron-backend.ts`、`fake-backend.ts`、`noop-backend.ts`、`src/main/index.ts`、`src/main/ipc.ts`、`src/shared/ipc.ts`、`src/preload/index.ts`、`src/renderer/src/api.ts`、`updates/useUpdateUi.ts`、`updates/prompt.ts`、`updates/UpdateToast.tsx`、`SettingsDialog.tsx`、`App.tsx`、`styles/updates.css`、`tests/unit/update-service.test.ts`、`update-prompt.test.ts`、`update-status.test.ts`、`fake-update-backend.test.ts`、`tests/e2e/updates-check.spec.ts`；新增：`tests/unit/electron-update-backend.test.ts`、`tests/e2e/updates-install.spec.ts` |
| 验证 | 已通过：`pnpm test`（54 files / 661 tests）、`pnpm typecheck`、`pnpm lint`、`pnpm build`、相关 E2E（28 passed / 2 skipped；打包后冒烟 1 passed / 1 skipped）；未覆盖：真实 GitHub 下载、真实 NSIS 静默安装与自启，见下 |

## 改了什么

发现新版后，用户点一次「确认更新」（自动更新关闭、手动检查时为「下载并更新」）即授权同一版本的下载、安装与重启。主进程 `UpdateService` 推进 `available → downloading(0..100) → countdown(10..1) → installing`：倒计时可取消并转 `ready`，`ready` 可再次「重启并安装」重新倒计时；下载中或倒计时中关闭自动更新立即撤销尚未开始的自动安装（下载允许继续，完成后进 `ready`；重新打开开关不恢复这次授权）；下载/安装失败进入带阶段与中文原因的错误状态，全局提示与关于页提供「重试」，不自动循环。真实 `electron-updater` 适配器补全进度/下载完成/错误事件、`downloadUpdate()` 和 `quitAndInstall(silent, runAfter)`；安装前先等待既有 `flushSessionState` 落盘，再以 `quitAndInstall(true, true)` 静默安装并自启。关于页与右下角提示按阶段给出进度、倒计时、取消、重启并安装或重试。

## 影响面

- 直接调用方：`src/main/index.ts:105` 构造 `UpdateService`，在假环境注入缩短的检查/倒计时参数，并注入 `beforeInstall`；`src/main/ipc.ts:518`–`:536` 新增四个动作通道；`src/main/ipc.ts:507` 既有设置更新在落盘后调用 `setAutoUpdateEnabled`，本票扩展了它对 `downloading`/`countdown`/`ready` 的撤销语义；`src/renderer/src/App.tsx:662` 把新动作同时传给 `SettingsDialog` 与 `UpdateToast`。
- 间接影响：`src/shared/ipc.ts:66` 的通道表与 `src/preload/index.ts:215`、`src/renderer/src/api.ts:100` 的桥接层一起扩展；`src/renderer/src/updates/prompt.ts:14` 的提示可见性从「仅 available/ready」改为按阶段可见，`tests/e2e/updates-check.spec.ts` 的三档尺寸用例同步核对两个按钮；`src/main/index.ts:168` 的普通退出 `before-quit` 流程未改。
- 未确认的调用方：全仓 `grep` `UpdateBackend`、`UpdateService`、`api.updates`、`window.cmdpower.updates` 只命中上述源码、测试与 `tests/unit/metrics.test.ts` 中 `updates: {} as never` 的既有桩。

## 实现核心

1. **状态机的授权与撤销分离**（`src/main/updates/service.ts:41`、`:69`–`:123`、`:227`–`:241`）。`confirm()` / `installReady()` 记录 `installAuthorized`；下载完成后是否进倒计时看这份授权，而不是看完成瞬间的开关值。这样「自动更新关闭时手动点下载并更新」仍一次授权到安装（规格用户故事 10），而下载中/倒计时中关闭开关会撤销这次自动安装（故事 11），下载完成后进入 `ready`；重新打开只恢复检查调度。`cancelCountdown()` 转 `ready` 并撤销自动授权，`retry()` 下载沿用同版本授权，重试安装重新走完整倒计时。
2. **事件与 Promise 统一收敛、失败不卡阶段**（`service.ts:182`–`:260`、`:282`–`:305`）。下载进度只接受有效数字并夹取、四舍五入到 0..100；下载完成由 `update-downloaded` 事件驱动，同时以 `downloadUpdate()` resolve 作为事件缺失时的兜底；`download-progress` 之外的事件只按当前阶段消费：`downloading` 的 error 事件与 Promise 拒绝都归到 `error(download, version)`，`installing` 的同步抛错或 error 事件归到 `error(install, version)`；阶段与每次下载的 token 共同挡住过期/重复事件。`installNow` 先置 `installing`、等待 `beforeInstall`（失败也继续，对齐普通退出 `src/main/index.ts:168` 的 `.finally(() => app.quit())`），再用 token 核实仍处于 `installing` 后调用安装。
3. **真实适配器与测试假后端同接口**（`src/main/updates/backend.ts:19`、`electron-backend.ts:15`、`fake-backend.ts:44`）。真实适配器保持 `autoDownload=false`、`autoInstallOnAppQuit=false`、`allowPrerelease=false`、`allowDowngrade=false`，把 `download-progress`/`update-downloaded`/`error` 转发给服务，并把 `quitAndInstall(silent, runAfter)` 原样交给 `autoUpdater.quitAndInstall`。假后端只由 `CMDPOWER_TEST_UPDATE=1` 选择，新增 `..._DOWNLOAD_MS`、`..._DOWNLOAD_STEPS`、`..._FAIL_DOWNLOADS`、`..._FAIL_INSTALLS` 与日志 `download-start`/`progress`/`download-done`/`download-fail`/`install`；`CMDPOWER_TEST_UPDATE_COUNTDOWN_SECONDS` 只在假环境缩短倒计时（默认仍是 10）。
4. **UI 在关于页与提示按阶段一致**（`src/renderer/src/SettingsDialog.tsx:439`–`:515`、`updates/UpdateToast.tsx:17`–`:64`、`updates/useUpdateUi.ts:54`–`:59`、`styles/updates.css:28`–`:33`）。`available`/`ready` 的确认与「稍后」按版本号去重，`downloading` 在两个位置显示进度条，`countdown` 显示剩余秒与「取消」，`ready` 提供「重启并安装」，下载/安装错误显示「重试」，`error(check)` 仍只在关于页。右下角提示的文案区是 `role="status"` live region，按钮在 live region 之外且全部为原生按钮；下载/倒计时/安装/下载安装错误阶段的提示 z-index 高于弹框，所以开着设置弹框时也能点提示上的「取消」或「重试」；`available`/`ready` 仍沿用 03 在弹框之下的约定，此时弹框内的关于页提供同名操作入口。进度条使用原生 `<progress>`，样式复用主题令牌。

## 架构图

```mermaid
flowchart LR
  IDX["main/index.ts<br/>beforeInstall + 假环境倒计时"]
  IPC["main/ipc.ts<br/>updates:confirm 等动作"]
  SVC["UpdateService<br/>updates/service.ts"]
  PORT["UpdateBackend<br/>updates/backend.ts"]
  REAL["createElectronUpdateBackend<br/>updates/electron-backend.ts"]
  FAKE["createFakeUpdateBackend<br/>updates/fake-backend.ts"]
  NOOP["createNoopUpdateBackend<br/>updates/noop-backend.ts"]
  PRE["preload/index.ts<br/>updates 桥"]
  API["renderer/src/api.ts"]
  HOOK["useUpdateUi.ts"]
  UI["SettingsDialog / UpdateToast"]
  SHARED["shared/ipc.ts<br/>通道与 UpdateState"]
  IDX --> SVC
  IPC --> SVC
  SVC --> PORT
  PORT --> REAL
  PORT --> FAKE
  PORT --> NOOP
  HOOK --> API --> PRE --> IPC
  UI --> HOOK
  SHARED -.-> SVC
  SHARED -.-> IPC
```

## 流程

```mermaid
flowchart TD
  A["available(version)"] -->|"confirm() 一次授权"| D["downloading(percent 0..100)"]
  D -->|"downloaded / downloadUpdate resolve，且 installAuthorized"| C["countdown(seconds=10)"]
  D -->|"download error 事件 / Promise 拒绝"| ED["error(download, version)"]
  D -->|"关闭开关已撤销授权，之后 downloaded"| R["ready(version)"]
  C -->|"取消 / 关闭自动更新"| R
  C -->|"每秒递减到 0"| I["installing"]
  I -->|"await beforeInstall，再 quitAndInstall(true, true)"| OK["静默安装并自启<br/>[真实副作用未在测试执行]"]
  I -->|"同步抛错 / error 事件"| EI["error(install, version)"]
  ED -->|"retry() 同版本重新下载"| D
  EI -->|"retry() 重新走完整倒计时"| C
  R -->|"installReady() 手动重启并安装"| C
```

## 时序

```mermaid
sequenceDiagram
  participant UI as UpdateToast / SettingsDialog
  participant API as preload/api.ts
  participant IPC as main/ipc.ts
  participant SVC as UpdateService
  participant BE as UpdateBackend
  participant FS as flushSessionState [未改]
  UI->>API: confirm() / retry()
  API->>IPC: updates:confirm / updates:retry
  IPC->>SVC: confirm() / retry()
  SVC->>BE: downloadUpdate()
  BE-->>SVC: onProgress / onDownloaded / onError
  SVC-->>UI: updates:state 完整快照
  UI->>API: cancelCountdown() 或 installReady()
  API->>IPC: updates:cancelCountdown / updates:installReady
  IPC->>SVC: cancelCountdown() / installReady()
  SVC-->>UI: ready 或 countdown
  Note over SVC: 倒计时逐秒更新；到 0 或安装重试后重新倒计时
  SVC->>FS: await beforeInstall()
  FS-->>SVC: 落盘完成，失败也继续
  SVC->>BE: quitAndInstall(true, true)
  SVC-->>UI: installing，或 error(install, version)
```

## 风险与未验证项

- 没有执行真实 GitHub Releases 下载、真实 NSIS 安装或真实退出自启：按规格 E2E 全部走 `CMDPOWER_TEST_UPDATE=1` 假后端；真实适配器只由 `tests/unit/electron-update-backend.test.ts` 用 mock 的 `electron-updater` 核对配置、事件与调用参数，不代表真实安装成功。未签名安装包仍可能被 Windows 提示或拦截。
- `beforeInstall` 与真实 `before-quit` 的两次交互没有在真实安装中跑过；单测验证了 `installing` 时先等待注入的落盘再调用安装，真实主进程只是把既有 `flushSessionState` 传进去。普通退出的落盘由 `tests/e2e/session-restore.spec.ts` 回归通过。
- 本票未实现 05 的 blocker 上报与全局安全确认框，也未经由 IPC 暴露 `confirmSafety`/`later`/`setBlockers`；`safety` 阶段仍不可达，`confirm()` 在本票范围内直接按用户点击开始下载。06 的跨启动 `ready`、缓存复用与清理也未实现；因此本票取消倒计时后的 `ready` 只在当前进程内有效，普通退出不安装。 
- `tests/e2e/packaged.spec.ts` 中「静默安装后的可执行文件可启动」仍因未设置 `CMDPOWER_INSTALLED_EXE` 跳过；`pnpm build` 生成的安装包未在真实安装流程中执行。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm test` | exit 0：54 files / 661 tests passed（stderr 有既有 node-pty `AttachConsole failed` 噪声，不影响退出码） |
| `pnpm typecheck` | exit 0 |
| `pnpm lint` | exit 0 |
| `pnpm exec electron-vite build` | exit 0 |
| `pnpm build` | exit 0；生成 `release/cmdpower Setup 0.1.0.exe`、blockmap 与 `latest.yml`（未签名） |
| `pnpm exec playwright test tests/e2e/updates-check.spec.ts tests/e2e/updates-install.spec.ts tests/e2e/settings-about.spec.ts tests/e2e/settings-nav.spec.ts tests/e2e/settings.spec.ts tests/e2e/session-restore.spec.ts tests/e2e/dialog-shell.spec.ts tests/e2e/theme-consistency.spec.ts tests/e2e/packaged.spec.ts` | exit 0：28 passed / 2 skipped（打包相关两条在构建前因无常驻 `release/win-unpacked` 跳过） |
| `pnpm exec playwright test tests/e2e/packaged.spec.ts`（`pnpm build` 后） | exit 0：1 passed / 1 skipped（静默安装后可执行文件用例无 `CMDPOWER_INSTALLED_EXE`） |
| `git diff --check` | exit 0（仅行尾 CRLF 提示） |

新增/扩展单测：`tests/unit/update-service.test.ts`（检查 10 条保持通过；新增 15 条覆盖确认到安装、取消/重装、开关各阶段、下载与安装失败/重试、重复与过期动作、落盘顺序与失败继续）、`tests/unit/fake-update-backend.test.ts`（7 条）、`tests/unit/electron-update-backend.test.ts`（2 条）、`tests/unit/update-prompt.test.ts`（5 条）、`tests/unit/update-status.test.ts`（3 条）。新增 E2E：`tests/e2e/updates-install.spec.ts`（5 条）。
