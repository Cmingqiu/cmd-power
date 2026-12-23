# 自动/手动检查更新与发现新版本提醒（工单 03）

| 项 | 值 |
|---|---|
| 日期 | 2026-12-23 |
| 规模 | N |
| 改动文件 | 新增：`src/main/updates/`（backend、service、error、electron/fake/noop 后端、notifications、notification-policy）、`src/renderer/src/updates/`、`src/renderer/src/styles/updates.css`、`tests/unit/update-*.test.ts`、`tests/unit/fake-update-backend.test.ts`、`tests/e2e/updates-check.spec.ts`；修改：`src/shared/ipc.ts`、`src/main/index.ts`、`src/main/ipc.ts`、`src/preload/index.ts`、`src/renderer/src/api.ts`、`src/renderer/src/App.tsx`、`src/renderer/src/SettingsDialog.tsx`、`src/renderer/src/main.tsx`、`tests/e2e/settings-about.spec.ts`、`tests/e2e/packaged.spec.ts`、`tests/unit/history-store.test.ts`、`tests/unit/metrics.test.ts` |
| 验证 | 已通过：`pnpm test`、`pnpm typecheck`、`pnpm lint`、`pnpm build`、相关 Playwright E2E（见下）；未覆盖：真实 GitHub Releases 检查与真实 Windows 通知点击 |

## 改了什么

应用现在能发现并告知可用更新，但本票不下载：主进程持有唯一 `UpdateState`，自动更新开启时启动约 5 秒后首检、之后每 4 小时检查；手动「检查更新」不受开关限制；关闭开关持久化成功后立即清除定时器且不再自动请求。「关于CmdPower」显示空闲/检查中/已是最新/发现新版本/可读失败；发现正式稳定新版时在应用右下角显示不抢焦点的非模态提示（版本号 + 「稍后」），「稍后」只记在渲染层本次运行内、不改变主进程状态；窗口最小化时主进程按版本每次运行最多发一条系统通知，测试假后端下不创建真实通知。下载/安装/倒计时/安全确认与跨启动待安装留给 04/05/06，仅在共享联合类型中预留阶段字段。

## 影响面

- 直接调用方：`src/main/index.ts:98` 选择后端并创建 `UpdateService`；`src/main/ipc.ts:501` 的 settings 更新在持久化成功后调用 `setAutoUpdateEnabled`；`src/renderer/src/App.tsx:112` 通过 `useUpdateUi` 订阅状态并挂载 `UpdateToast`；`src/renderer/src/SettingsDialog.tsx:451` 渲染更新状态与手动检查入口。
- 间接影响：`tests/unit/history-store.test.ts`、`tests/unit/metrics.test.ts` 的 `registerIpc` 依赖桩补齐 `updates`；`tests/e2e/settings-about.spec.ts` 按新界面更新断言；`tests/e2e/packaged.spec.ts` 的打包冒烟显式启用假后端，避免真实网络请求。
- 未确认的调用方：全仓检索 `UpdateService`、`api.updates`、`window.cmdpower.updates`，除上述位置与新增测试外无其它调用方。

## 实现核心

1. `UpdateService`（`src/main/updates/service.ts:23`）不 import Electron/electron-updater，backend、`onState` 与延迟参数注入，便于 Vitest fake timers 驱动；状态推进全部经 `runCheck` 与 `scheduledCheck`，`isBusy` / `isPending` 守卫重复与待处理中的自动检查，`isStableVersion`（`:9`）过滤预发布版本，`readableUpdateError`（`src/main/updates/error.ts:8`）把异常折成中文原因且不带堆栈。
2. 真实 `createElectronUpdateBackend`（`src/main/updates/electron-backend.ts:8`）只把 `autoUpdater.checkForUpdates()` 结果映射为 `UpdateCheckOutcome`，并显式设置 `autoDownload=false`、`autoInstallOnAppQuit=false`、`allowPrerelease=false`、`allowDowngrade=false`；`src/main/index.ts:99` 仅在 `app.isPackaged` 且未设 `CMDPOWER_TEST_UPDATE=1` 时选择它，开发态走不联网空操作后端，测试态走按环境变量驱动的假后端。
3. 渲染层 `useUpdateUi` 订阅主进程完整快照，手动检查时清空 `dismissedVersion`；`visibleUpdatePrompt`（`src/renderer/src/updates/prompt.ts:7`）只对 `available`/`ready` 且版本号不等于稍后版本返回提示；系统通知策略 `shouldNotifyUpdate`（`src/main/updates/notification-policy.ts:12`）要求启用、窗口最小化、系统支持且该版本未通知，`createUpdateNotifier`（`src/main/updates/notifications.ts:11`）只在点击时恢复/聚焦窗口。

## 架构图

```mermaid
flowchart LR
  IDX["src/main/index.ts 后端选择"] --> SVC["UpdateService<br/>updates/service.ts"]
  IPCM["src/main/ipc.ts<br/>updates:check / getState"] --> SVC
  SVC --> PORT["UpdateBackend<br/>updates/backend.ts"]
  PORT --> REAL["createElectronUpdateBackend<br/>updates/electron-backend.ts"]
  PORT --> FAKE["createFakeUpdateBackend<br/>updates/fake-backend.ts"]
  PORT --> NOOP["createNoopUpdateBackend<br/>updates/noop-backend.ts"]
  IDX --> NOTI["createUpdateNotifier<br/>updates/notifications.ts"]
  SHARED["UpdateState / IPC<br/>shared/ipc.ts"] -.-> SVC
  PRELOAD["preload/index.ts updates 桥"] -.-> SHARED
  API["renderer/src/api.ts updates 包装"] --> PRELOAD
  HOOK["useUpdateUi<br/>renderer/src/updates/useUpdateUi.ts"] --> API
  VIEW["SettingsDialog / UpdateToast"] --> HOOK
```

## 检查状态流程

```mermaid
flowchart TD
  IDLE["idle（初始）"] -->|start 且 autoUpdate 开：5s 后| CHECKING
  ENABLE["setAutoUpdateEnabled(true)"] -->|清除旧定时器，重新 5s 首检| CHECKING
  MANUAL["手动 check()"] -->|非 busy| CHECKING
  CHECKING -->|not-available 或非稳定版| LATEST["up-to-date"]
  CHECKING -->|available 且稳定| AVAILABLE["available(version)"]
  CHECKING -->|异常| ERROR["error(check, message)"]
  LATEST -->|每 4h 定时| CHECKING
  ERROR -->|下次 4h 或手动 check| CHECKING
  AVAILABLE -.->|4h 定时跳过 pending；手动 check 可重查| CHECKING
  DISABLE["setAutoUpdateEnabled(false)"] --> CLEAR["clearTimers() 不再自动请求"]
  DISABLE -.->|手动 check 仍可用| CHECKING
```

## 检查与状态推送时序

```mermaid
sequenceDiagram
  participant UI as useUpdateUi.ts
  participant PRE as preload/index.ts
  participant IPC as main/ipc.ts
  participant SVC as updates/service.ts
  participant BACK as updates/backend.ts
  participant WIN as main/index.ts (BrowserWindow)
  UI->>PRE: getState()
  PRE->>IPC: updates:getState
  IPC->>SVC: getState()
  SVC-->>UI: 完整 UpdateState 快照
  UI->>PRE: check()
  PRE->>IPC: updates:check
  IPC->>SVC: check()
  SVC->>SVC: setState(checking)
  SVC-->>WIN: onState -> webContents.send(updates:state)
  WIN-->>UI: onState(完整快照)
  SVC->>BACK: checkForUpdates()
  BACK-->>SVC: available / not-available / reject
  SVC->>SVC: setState(available / up-to-date / error)
  SVC-->>WIN: onState -> 通知策略 + webContents.send
  WIN-->>UI: onState(完整快照)
```

## 风险与未验证项

- 真实 `electron-updater` 的 GitHub 请求、下载与安装未在测试中执行（按规格仅用假后端；本票也无下载流程）。构建产物已核对 `out/main/index.js` 含上述四个 updater 配置且打包内 `app-update.yml` 指向 `Cmingqiu/cmd-power`。
- 真实 Windows 系统通知的桌面展示与点击后恢复窗口未做人工/OS 级端到端验证；`notifications.ts` 的通知策略与点击恢复用 Electron mock 单测覆盖，E2E 的假后端模式禁用真实通知。真实最小化流程未跑 E2E。
- `downloading` / `safety` / `countdown` / `ready` / `installing` 已在 `UpdateState` 预留，但本票不会进入这些阶段，也不提供确认/下载/安装/安全对话框业务；对应状态机由 04/05/06 扩展。
- 开发/未打包且未设假后端时，检查按空操作返回「已是最新」，不访问网络；这符合规格的「开发态保持空操作」，但不是真实检查结果。
- 未运行全量 E2E，只跑本票相关 E2E 集合；`packaged.spec.ts` 的静默安装后可执行文件用例因未设置 `CMDPOWER_INSTALLED_EXE` 跳过。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm test` | 53 files / 637 tests passed，exit 0 |
| `pnpm typecheck` | exit 0 |
| `pnpm lint` | exit 0 |
| `pnpm build` | exit 0；生成 `release/cmdpower Setup 0.1.0.exe`、blockmap、`latest.yml` 与 `app-update.yml`；`out/main/index.js` 含 updater 配置 |
| `pnpm exec playwright test tests/e2e/updates-check.spec.ts tests/e2e/settings-about.spec.ts tests/e2e/settings-nav.spec.ts tests/e2e/settings.spec.ts tests/e2e/theme-consistency.spec.ts tests/e2e/packaged.spec.ts` | 13 passed，1 skipped（静默安装用例无 `CMDPOWER_INSTALLED_EXE`），exit 0 |
| `git diff --check` | exit 0 |

新增单测：`tests/unit/update-service.test.ts`（10）、`update-prompt.test.ts`（3）、`update-status.test.ts`（2）、`update-notification.test.ts`（3）、`update-notifier.test.ts`（2）、`fake-update-backend.test.ts`（3）。新增 E2E：`tests/e2e/updates-check.spec.ts`（4）。`pnpm build` 后另用假后端启动 `release/win-unpacked/cmdpower.exe` 的打包冒烟通过（1 passed，1 skipped）。
