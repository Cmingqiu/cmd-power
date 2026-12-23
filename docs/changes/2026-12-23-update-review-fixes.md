# 更新审查修复（错误码契约、待处理检查、提示穿透与授权收敛）

| 项 | 值 |
|---|---|
| 日期 | 2026-12-23 |
| 规模 | N |
| 改动文件 | `src/shared/ipc.ts`、`src/main/updates/error.ts`、`src/main/updates/service.ts`、`src/renderer/src/error-text.ts`、`src/renderer/src/updates/status.ts`、`src/renderer/src/updates/UpdateToast.tsx`、`src/renderer/src/updates/actions.ts`（新增）、`src/renderer/src/SettingsDialog.tsx`、`src/renderer/src/styles/updates.css`、`README.md`、`docs/changes/2026-12-23-update-download-install.md`（仅清行尾空格）及对应单测/E2E |
| 验证 | 已通过：`pnpm test`、`pnpm typecheck`、`pnpm lint`、`pnpm exec electron-vite build`、指定 6 个 E2E 文件；未覆盖：真实 Windows 通知、真实 GitHub Releases 下载与真实 NSIS 静默安装自启（审查已接受为残余风险） |

## 改了什么

- 更新失败状态改为只传稳定 `UpdateErrorCode`，中文文案只在渲染层由 `updateErrorText` 按码映射；未知错误不再透出原始异常文本、堆栈或外部报文。
- `ready` 状态下手动「检查更新」现在真的向后端查询：同版本保持 `ready`、更高版本清理旧待安装记录进入 `available`、源不再提供该版本则清记录进入 `up-to-date`、手动失败进入 `error(check)` 且记录保留，成功重查恢复 `ready`。
- 4 小时自动检查在 `available` / `ready` 待处理期间继续运行，后台查询不闪 `checking`、不覆盖待处理状态；同版本或失败不重复推送，更高版本进入新 `available`，源不再提供则清记录进入 `up-to-date`；`downloading`/`safety`/`countdown`/`installing` 等忙碌阶段仍跳过。
- 更新 toast 根节点与非交互内容 `pointer-events: none`，只有按钮恢复 `pointer-events: auto`，浮层下的终端可继续接收鼠标输入。
- 更新服务的两个授权布尔量收敛为单一 `UpdateAuthorization`（`none` / `normal` / `safety-confirmed`），撤销集中到 `clearAuthorization()`，进入安全确认统一走 `requireSafety()`；界面侧由 `updateActionVisibility` 统一推导阶段动作与忙碌禁用。
- `tests/e2e/security.spec.ts` 的精确 top-level bridge keys 与 namespace 白名单登记 `updates` 及全部 10 个方法；同步修正过时测试（待处理跳过定时检查、错误消息原文期望）。

## 影响面

- 共享契约：`src/shared/ipc.ts:90` 新增 `UpdateErrorCode`，`src/shared/ipc.ts:107` 的 `error` 分支改为 `code`。
- 主进程分类：`classifyUpdateError`（`src/main/updates/error.ts:10`）被 `UpdateService` 的状态检查、下载失败、安装失败三处调用（`src/main/updates/service.ts:357`、`487`、`551`）。
- 渲染层文案：`updateStatusText`（`src/renderer/src/updates/status.ts:30`）调用 `updateErrorText`（`src/renderer/src/error-text.ts:39`）；toast 与关于页共用 `updateActionVisibility`（`src/renderer/src/updates/actions.ts:13`）。
- 异步调度：`UpdateService.check()` / `scheduledCheck()` 进入 `runCheck(mode)`（`src/main/updates/service.ts:329`），`isBusy()` 新增在途检查标志，定时器与 IPC 入口不变。
- 未确认的调用方：未发现其它引用 `phase: 'error'` 或 `readableUpdateError` 的源码/测试。

## 实现核心

- 错误码契约：主进程只做异常分类（网络、404、403、429、其它），`UpdateState` 不携带任何原始诊断文本；渲染层 `error-text.ts` 维护固定中文映射，未知码回落固定文案。
- 检查语义：`runCheck(mode)` 区分 `manual` 与 `auto`；`auto` 在当前为 `available`/`ready` 时走静默分支，仅在结果确实改变状态时 `setState`，失败保留原状态；手动检查仍先进入可见 `checking`。`checkInFlight` 保证同一时刻只有一个检查在途，并在静默检查期间忽略待处理的确认/安装动作，避免并发流程。
- 授权意图：`finishDownload()` 按单一 `authorization` 决定进入 `ready`、直接安装或倒计时；`clearAuthorization()` / `requireSafety()` 集中处理取消倒计时、安全框稍后、关闭自动更新等撤销路径。
- 鼠标穿透：`.update-toast` 与子内容不参与命中（`src/renderer/src/styles/updates.css:25`），`.update-toast button` 恢复为可点击（`src/renderer/src/styles/updates.css:60`）。

## 架构

```mermaid
flowchart LR
  IPC["src/shared/ipc.ts UpdateErrorCode / UpdateState"] --> ERR["src/main/updates/error.ts classifyUpdateError"]
  ERR --> SVC["src/main/updates/service.ts UpdateService"]
  SVC --> IPC
  IPC --> STATUS["src/renderer/src/updates/status.ts updateStatusText"]
  STATUS --> TXT["src/renderer/src/error-text.ts updateErrorText"]
  ACT["src/renderer/src/updates/actions.ts updateActionVisibility"] --> TOAST["src/renderer/src/updates/UpdateToast.tsx"]
  ACT --> SETTINGS["src/renderer/src/SettingsDialog.tsx"]
  CSS["src/renderer/src/styles/updates.css .update-toast"] --> TOAST
```

## 流程

```mermaid
flowchart TD
  CHECK["UpdateService.check / scheduledCheck"] --> BUSY{"isBusy?"}
  BUSY -->|是| SKIP["忽略"]
  BUSY -->|否| MODE{"mode"}
  MODE -->|manual| VISIBLE["setState checking"]
  MODE -->|auto 且 available/ready| SILENT["保持当前待处理状态"]
  VISIBLE --> QUERY["backend.checkForUpdates()"]
  SILENT --> QUERY
  QUERY --> RES["resolveCheckOutcome"]
  RES -->|同版本可用| READY["ready"]
  RES -->|更高稳定版| AVAILABLE["清旧记录 → available"]
  RES -->|无更新| UPTODATE["清记录 → up-to-date"]
  QUERY -->|失败 auto+pending| KEEP["保留原状态"]
  QUERY -->|失败 manual| ERROR["error(check, code)"]
```

## 时序

```mermaid
sequenceDiagram
  participant UI as 设置/提示
  participant SVC as UpdateService
  participant BE as UpdateBackend
  participant STORE as PendingUpdateStore [未改]
  UI->>SVC: check() / scheduledCheck()
  SVC->>BE: checkForUpdates()
  BE-->>SVC: outcome
  SVC->>STORE: read() / clear()
  SVC-->>UI: onState(ready | available | up-to-date | error)
  Note over SVC,UI: 静默检查不推送 checking，同版本/失败不重复推送
```

## 风险与未验证项

- 真实 Windows 系统通知展示/点击、真实 GitHub Releases 查询下载与真实 NSIS 静默安装自启仍无自动化覆盖，沿用审查接受的残余风险；本轮只跑假后端 E2E 与适配器/服务单测。
- 静默自动检查在途期间（单个网络请求窗口）对 `ready`/`available` 的确认/安装动作会被忽略，保证同一时刻只有一个检查或更新流程；检查结束后的手动操作照常。未新增单独的界面忙碌状态字段。
- E2E 测试 helper 与单测 `FakeBackend` 形状重复保持原样，审查处置将其列为后续维护项，本次不做大范围重写。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm test` | exit 0：59 files / 704 tests passed（stderr 有既有 node-pty `AttachConsole failed` 噪声，不影响退出码） |
| `pnpm typecheck` | exit 0 |
| `pnpm lint` | exit 0 |
| `pnpm exec electron-vite build` | exit 0 |
| `pnpm exec playwright test tests/e2e/updates-check.spec.ts tests/e2e/updates-install.spec.ts tests/e2e/updates-safety.spec.ts tests/e2e/updates-pending.spec.ts tests/e2e/settings-about.spec.ts tests/e2e/security.spec.ts --reporter=line` | exit 0：21 passed（2.7m） |
| `git diff --check` | exit 0 |
