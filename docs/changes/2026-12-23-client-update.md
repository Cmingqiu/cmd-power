# 客户端更新与「关于CmdPower」设置

| 项 | 值 |
|---|---|
| 日期 | 2026-12-23 |
| 规模 | N（新模块、新依赖、新 IPC、主进程/渲染层/发布链路） |
| 改动文件 | 新增 `src/main/updates/*`、`src/renderer/src/updates/*`、`tests/unit/update-*.test.ts`、`tests/unit/pending-update-store.test.ts`、`tests/e2e/updates-*.spec.ts`、`.github/workflows/release.yml`；修改 `src/shared/ipc.ts`、`src/main/index.ts`、`src/main/ipc.ts`、`src/main/store/settings.ts`、`src/preload/index.ts`、`src/renderer/src/api.ts`、`App.tsx`、`SettingsDialog.tsx`、`DialogShell.tsx`、`error-text.ts`、`files/FileDialog.tsx`、`files/FilesPane.tsx`、`styles/updates.css`、`styles/dialogs.css`、`package.json`、`pnpm-lock.yaml`、`README.md`、相关测试与改动文档 |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`pnpm test`（714）、`pnpm build`、更新/设置/安全相关 E2E 22 passed；完整 E2E 与未覆盖项见下 |

## 改了什么

设置里新增「关于CmdPower」分类：展示应用名称、当前版本、自动更新开关（默认开启）、更新状态与手动检查；版本检查、单次确认后的下载/倒计时/静默安装重启、活跃终端与未保存草稿的安全确认、关闭自动更新的中断语义、失败重试及跨启动待安装均已接通。同时补上 Windows x64 NSIS 的 GitHub Releases 发布工作流。仅内部无签名使用。

## 影响面

- 直接调用方：`src/main/index.ts:98-118` 组装真实/假/空更新后端、`PendingUpdateStore`、通知与安装前会话落盘（`flushSessionState`，`:115`）；`src/main/ipc.ts:512-556` 将设置开关与更新动作暴露为 IPC；`src/preload/index.ts:216-243` 暴露受限的 `updates` 命名空间；`src/renderer/src/App.tsx:113-130,705-724` 挂载 `useUpdateUi`、安全计数、`SafetyDialog`、`UpdateToast` 并把更新 props 传入 `SettingsDialog`。
- 间接影响：`src/renderer/src/files/FileDialog.tsx:63-73` 新增 `onDirtyChange`，经 `FilesPane.tsx:829` 和 `App.tsx:115-129` 汇总为更新 blocker；`SettingsDialog` 设置写盘成功后才在 `src/main/ipc.ts:512` 同步自动更新调度；`src/main/updates/service.ts:561-579` 安装前等待现有 `beforeInstall`（会话清单落盘），随后调用 `quitAndInstall(true,true)`；`electron-updater` 配置 `autoDownload=false`、`autoInstallOnAppQuit=false`、`allowPrerelease=false`、`allowDowngrade=false`（`src/main/updates/electron-backend.ts:14-23`），普通退出不安装。
- 未确认的调用方：更新动作只经 `src/renderer/src/updates/useUpdateUi.ts:23-84` 的 `api.updates` 调用；`registerIpc` 测试桩已同步。旧中间改动文档已合并到本文件，不再分别保留。

## 实现核心

1. **唯一状态机在主进程，Electron 依赖留在薄适配器。** `src/main/updates/service.ts:97` 的 `UpdateService` 不 import Electron，按 `UpdateState`（`src/shared/ipc.ts:90-111`）维护单一状态并推送全量快照；`UpdateBackend`（`src/main/updates/backend.ts:14-35`）屏蔽 electron-updater 事件/调用，`src/main/updates/electron-backend.ts:14-76` 是真实接线，`src/main/updates/fake-backend.ts:77` 只在 `CMDPOWER_TEST_UPDATE=1` 生效（`src/main/index.ts:98-104`），开发态走 noop。未知错误在 main 只映射成 `UpdateErrorCode`（`src/main/updates/error.ts:10-20`），中文文案由渲染层 `updateErrorText` 决定（`src/renderer/src/error-text.ts:39-41`）。
2. **单次确认 + 授权枚举 + 安全例外。** 授权意图收敛为 `UpdateAuthorization = 'none' | 'normal' | 'safety-confirmed'`（`service.ts:79,146-171,480-506`）。无 blocker 时 `confirm()` 直接下载，记录进入 `countdown` 后自动安装；有 blocker 时先进入 `safety(next=download)`，`confirmSafety()` 后才下载并在完成时直接安装（不再第三次确认/倒计时）。下载完成后先同步写 `PendingUpdateStore`（`service.ts:480-506,529-539`；`pending-store.ts:24-76` 写 userData 下 `pending-update.json`）；重启后同版本成功检查直接恢复 `ready`，首次 `installReady()` 经后端 `downloadUpdate()` 校验/复用 `electron-updater` 缓存（`service.ts:215-229,460-478`），缓存失效时此次点击已授权重下。关闭自动更新撤销未开始安装的授权；自动检查结果回来时若开关已关则丢弃（`service.ts:255-276,336-394`）。
3. **安全确认来自真实 UI 现场，只多确认一次。** 已连接终端数取 `tabs.tabs` 中 `status === 'connected'` 的数量，未保存草稿由每个文件弹框上报并按面板 key 汇总（`App.tsx:115-130,630,652`，`FileDialog.tsx:63-73`）。`setBlockers` 在确认、下载完成、倒计时、`installReady`、安装重试各节点读取最新计数；`SafetyDialog` 默认聚焦「稍后」（`src/renderer/src/updates/SafetyDialog.tsx:16-92`），确认后文案明确说明下一步且不自动聚焦确认键。各阶段动作展示由共享 `updateActionVisibility`（`src/renderer/src/updates/actions.ts:13-35`）驱动，避免关于页和 toast 各写一份判断。
4. **检查在待处理状态仍工作，且不打扰。** 自动更新开启时启动约 5 秒后检查、之后每 4 小时；手动检查不受开关限制。`ready`/`available` 时手动检查会真实查询（同版本保留、更高版本替换为 available 并清旧记录、源撤下转 up-to-date、失败 `error(check)`）；自动检查在 pending 期间静默进行，不闪 `checking`、同版本/失败不重复通知，失败仅在关于页以 `checkError` 展示并保留待安装（`service.ts:336-394`；`SettingsDialog.tsx:441-473`）。手动/自动检查在途不会吞掉用户已可点击的确认/安装动作；状态变后旧检查结果被丢弃，关闭自动更新后的在途自动结果也被丢弃（`service.ts:336-392`）。
5. **发布链路与 UI 细节。** `package.json:21,85-93` 加入 `electron-updater@6.8.11` 并显式发布到 `Cmingqiu/cmd-power` 正式 release；`package.json:13-14` 区分本地 `build`（`--publish never`）与 `release`（`--publish always`）；`.github/workflows/release.yml:1-59` 支持 `v*` tag 与手动触发、tag/版本一致性校验、windows-latest + Node 24 + pnpm 12.11.2、最小 `contents: write`、`GH_TOKEN` 只取 `secrets.GITHUB_TOKEN`。更新 toast 固定窗口右下角、非模态、容器/非交互内容 `pointer-events:none` 仅按钮恢复（`src/renderer/src/styles/updates.css:5-60`）；系统通知由 main 在最小化时按版本每次运行最多一条（`src/main/updates/notifications.ts:11-44`，单测覆盖策略）。

## 流程

```mermaid
flowchart LR
  R["renderer: SettingsDialog / UpdateToast / SafetyDialog"] --> Hook["useUpdateUi"]
  Hook --> Api["api.updates"]
  Api --> Preload["preload updates"]
  Preload --> Ipc["main ipc updates"]
  Ipc --> Svc["UpdateService"]
  Main["main index 接线"] --> Svc
  Svc --> Port["UpdateBackend"]
  Port --> Real["electron-backend"]
  Port --> Fake["fake-backend (测试)"]
  Real --> EU["electron-updater 6.8.11"]
  Svc --> Store["PendingUpdateStore"]
  Files["App dirtyPanes / FileDialog"] --> Svc
  Files --> Ipc
```

```mermaid
flowchart TD
  Check["check() / scheduledCheck()"] --> Available["available"]
  Available -->|"confirm() 无风险"| Downloading["downloading"]
  Available -->|"confirm() 有 blocker"| SafeDownload["safety next=download"]
  SafeDownload -->|"confirmSafety()"| Downloading
  Downloading --> Downloaded["finishDownload() 写 pending"]
  Downloaded -->|"自动更新已关闭"| Ready["ready"]
  Downloaded -->|"有 blocker"| SafeInstall["safety next=install"]
  Downloaded -->|"无 blocker"| Countdown["countdown 10s"]
  SafeInstall -->|"confirmSafety()"| Installing["installing"]
  Countdown -->|"到时"| Installing
  Ready -->|"installReady() 缓存复用"| Countdown
  Installing -->|"installNow()"| Quit["quitAndInstall(true,true)"]
```

```mermaid
sequenceDiagram
  participant UI as renderer useUpdateUi
  participant S as UpdateService
  participant P as PendingUpdateStore
  participant B as electron-backend
  participant M as main/index.ts flushSessionState
  Note over S,P: 新进程检查命中同版本记录 -> ready
  UI->>S: installReady()
  S->>B: downloadUpdate() 校验缓存
  B-->>S: onDownloaded(version, downloadedFile)
  S->>P: persistPending(version, downloadedFile)
  S->>S: startCountdown(10s)
  Note over S: 倒计时结束 -> installNow()
  S->>M: beforeInstall() 等待会话落盘
  S->>B: quitAndInstall(true,true)
```

## 风险与未验证项

- 仅 Windows x64 NSIS 内部使用，无代码签名；Windows 可能提示未知发布者或拦截，不能承诺所有机器静默安装成功，也不能验证发布者身份。
- 真实 GitHub Releases 下载、真实 `electron-updater` 调用与缓存复用、NSIS 静默安装/自启以及真实 Windows 系统通知展示/点击未在发布/安装环境验证；目前证据为构建产物核对、适配器 mock 单测、fake 后端 E2E。需在真实旧版→新版发布流程中人工验收。
- `pending-update.json` 只校验版本/路径存在且非空，不保存校验和；真正的哈希校验与缓存失效重下交给 `electron-updater`，e2e 用 fake cache-hit 模拟。
- 静默自动检查在途时再次手动点「检查更新」会被单检查流忽略（已有检查正在进行）；用户确认/安装动作不受此限。该行为有单测记录。
- 验收环境 `node-pty` 会在 stderr 打印既有的 `AttachConsole failed` 辅助进程噪声，不影响退出码与测试结果；既有提示时序 E2E 在历史上存在偶发抖动（见 `docs/changes/2026-12-22-ssh-hint-popover.md:45`）。
- 首次启动真实通知依赖 Windows 应用身份/通知设置，当前只对策略与点击恢复做单测。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm typecheck` | exit 0 |
| `pnpm lint` | exit 0 |
| `pnpm test` | exit 0；59 files / 714 tests passed（含更新单测/集成测试） |
| `pnpm build` | exit 0；生成 `release/cmdpower Setup 0.1.0.exe`、blockmap、`release/latest.yml`、`release/win-unpacked/resources/app-update.yml`；安装包 SHA-512 与 `latest.yml` 一致，`app-update.yml` 指向 Cmingqiu/cmd-power、正式 latest；Authenticode 为 NotSigned |
| `pnpm exec playwright test tests/e2e/updates-check.spec.ts tests/e2e/updates-install.spec.ts tests/e2e/updates-safety.spec.ts tests/e2e/updates-pending.spec.ts tests/e2e/settings-about.spec.ts tests/e2e/security.spec.ts --reporter=line` | exit 0；22 passed（第二轮修复后、合并前同一 tree；合并后合并者复跑通过） |
| 全量 Playwright E2E（`pnpm exec playwright test --reporter=line`） | 两次全量均 exit 1，**未跑出全绿**：第 1 次 130 passed / 2 failed / 4 skipped（`session-restore.spec.ts:171`、`theme-overlays.spec.ts:231`）；第 2 次 129 passed / 3 failed / 4 skipped（`hints.spec.ts:459`、`session-restore.spec.ts:171`、`theme-consistency.spec.ts:341`）。失败均是本仓既有偶发时序/颜色/缩放用例（`docs/changes/2026-12-23-session-restore.md:135-138`、`docs/changes/2026-12-22-ssh-hint-popover.md:45` 已记录同类），不在本次更新逻辑改动路径；本轮单条复跑这些用例均出现过通过（`session-restore:171` 在单独复跑中通过，其他失败也在复跑通过）。上述定向集的 22 条 E2E 在两次全量中全部通过。 |
| `git diff --check 09914e2..HEAD` | exit 0（最终提交 `8216c6b` 文档合并后） |
