# 活跃终端与未保存草稿的安全确认（工单 05）

| 项 | 值 |
|---|---|
| 日期 | 2026-12-23 |
| 规模 | N |
| 改动文件 | 修改：`src/main/updates/service.ts`、`src/main/ipc.ts`、`src/shared/ipc.ts`、`src/preload/index.ts`、`src/renderer/src/api.ts`、`src/renderer/src/App.tsx`、`src/renderer/src/DialogShell.tsx`、`src/renderer/src/files/FileDialog.tsx`、`src/renderer/src/files/FilesPane.tsx`、`src/renderer/src/updates/useUpdateUi.ts`、`src/renderer/src/styles/updates.css`、`tests/unit/update-status.test.ts`、`tests/e2e/updates-install.spec.ts`；新增：`src/renderer/src/updates/SafetyDialog.tsx`、`tests/unit/update-safety.test.ts`、`tests/e2e/updates-safety.spec.ts` |
| 验证 | 已通过：`pnpm test`（55 files / 671 tests）、`pnpm typecheck`、`pnpm lint`、`pnpm exec electron-vite build`、相关 E2E（29 passed）；未覆盖：真实 GitHub 下载/NSIS 安装与自启、SSH 终端与多面板并存的独立 E2E、06 跨启动持久化 |

## 改了什么

渲染层持续把 `tabs` 中 `status === 'connected'` 的数量与所有文件编辑弹框的未保存草稿数上报给主进程；主进程在确认、下载完成、倒计时、`ready` 手动安装与安装重试等节点读取最新计数。存在风险时，首次确认进入 `safety(next=download)` 而不下载；安全确认框中的第二次明确确认可授权下载，下载完成后直接安装重启（不再倒计时或第三次确认）；下载中或倒计时中出现风险则转 `safety(next=install)`，确认后直接安装。全局安全确认框默认聚焦「稍后」，Esc/关闭/遮罩等同稍后并记入本次运行的 `dismissed`；`later()` 按下一步回到 `available` 或 `ready`，关闭自动更新沿用 04 的撤销语义。关于页与提示按主进程状态隐藏过期操作。

## 影响面

- 直接调用方：`src/renderer/src/App.tsx:116`–`:129` 汇总每个面板的 `reportDraft` 与已连接终端并调用 `api.updates.setBlockers`；`src/renderer/src/App.tsx:705` 在 `safety` 阶段挂载 `SafetyDialog`；`src/main/ipc.ts:528`–`:546` 注册 `confirmSafety`/`later`/`setBlockers` 三个通道，`updateBlockersSchema`（`:121`）要求非负整数；`src/main/updates/service.ts:77`–`:199` 扩展 `confirm`/`confirmSafety`/`setBlockers`/`later`/`retry`/`setAutoUpdateEnabled` 与安全标志。
- 间接影响：`src/preload/index.ts:220`–`:223` 与 `src/renderer/src/api.ts:105`–`:107` 桥接新动作；`src/renderer/src/updates/useUpdateUi.ts:57`–`:61` 暴露 `confirmSafety` 与带 `dismissed` 的 `later`；`src/renderer/src/files/FileDialog.tsx:63`–`:73` 上报 `dirty` 并在卸载时清掉，`FilesPane.tsx:72` 透传 `onDraftChange`；`src/renderer/src/DialogShell.tsx:17`、`:94`–`:95` 新增仅安全框使用的 `closeOnBackdrop`，既有弹框遮罩行为不变；`tests/e2e/updates-install.spec.ts` 中无风险链路用例先关闭默认本地终端，避免被 05 的安全确认阻断。
- 未确认的调用方：全仓检索 `setBlockers`、`confirmSafety`、`onDirtyChange`、`update-safety` 仅命中上述源码、测试与本文档。

## 实现核心

1. **主进程保存最新计数，安全确认用独立标志收口**（`src/main/updates/service.ts:48`–`:50`、`:91`–`:115`、`:304`–`:329`）。`blockers` 只保存并在关键节点读取；`setBlockers` 会在 `countdown` 且变为有风险时立即清计时转 `safety(install)`。`confirm()`/`installReady()`/安装重试遇到风险不再自动授权；`confirmSafety()` 置 `safetyConfirmed=true`，下载完成时先检查 `installAuthorized`（04 的关闭开关撤销）再检查该标记直接 `installNow`，所以后续计数变化既不取消也不再弹框；下载失败重试沿用 `safetyConfirmed`，安装失败重试重新按风险/倒计时判断。
2. **渲染层按面板键聚合草稿，不依赖假入口**（`src/renderer/src/App.tsx:112`–`:129`、`src/renderer/src/files/FileDialog.tsx:60`–`:73`）。每个主机面板与本地实例以独立键报告当前编辑弹框是否 `dirty`；文件保存、放弃、关闭、数据源切换卸载时的 effect 都回报 `false`，多面板互不覆盖。`tabs` 的 `status === 'connected'` 直接派生终端计数，初始为 `{0,0}`。
3. **安全框默认稍后，关闭路径统一回到 later**（`src/renderer/src/updates/SafetyDialog.tsx:16`–`:78`、`useUpdateUi.ts:59`–`:61`、`DialogShell.tsx:94`）。安全框列出实际存在的终端会话/未保存修改原因与下一步含义，按钮为「稍后」/「仍然更新」或「仍然重启并安装」；`autoFocus` 与 effect 都落到「稍后」。Esc 走既有 DialogShell 栈只关最上层；头部关闭、遮罩点击与 footer「稍后」都调用 `onLater`，hook 先记 `dismissedVersion` 再发 `later()`。卸载后尝试把焦点还给原按钮，否则回到关于页的主操作/设置页签。

## 架构图

```mermaid
flowchart LR
  Files["FilesPane.tsx / FileDialog.tsx"] --> App["App.tsx<br/>reportDraft + connectedTerminals"]
  App -->|setBlockers| IPC["main/ipc.ts"]
  Safety["SafetyDialog.tsx"] --> Hook["updates/useUpdateUi.ts"]
  Hook --> API["renderer/api.ts"] --> Preload["preload/index.ts"] --> IPC
  IPC --> SVC["UpdateService<br/>updates/service.ts"]
  SVC --> Backend["UpdateBackend [未改]"]
  SVC --> State["updates:state -> App [未改]"]
  State --> Safety
```

## 流程

```mermaid
flowchart TD
  A["available(version)"] -->|"confirm() 且 blocked"| SD["safety(next=download)"]
  A -->|"confirm() 无风险"| D["downloading"]
  SD -->|"later() / 关闭自动更新"| A2["available"]
  SD -->|"confirmSafety()"| D2["downloading（已安全确认）"]
  D -->|"完成且 blocked"| SI["safety(next=install)"]
  D -->|"完成无风险"| C["countdown"]
  D2 -->|"完成 / 下载重试后完成"| I["installing（直接安装）"]
  C -->|"setBlockers blocked"| SI
  C -->|"cancelCountdown / 关闭自动更新"| R["ready"]
  SI -->|"confirmSafety()"| I
  SI -->|"later() / 关闭自动更新"| R
  Ready["ready"] -->|"installReady() blocked"| SI
  Ready -->|"installReady() 无风险"| C
  ErrI["error(install)"] -->|"retry() blocked"| SI
  ErrI -->|"retry() 无风险"| C
  D -->|"关闭自动更新后完成"| R
  I -->|"await beforeInstall 后 quitAndInstall(true,true)"| Done["静默安装并自启<br/>[真实副作用未在测试执行]"]
```

## 时序

```mermaid
sequenceDiagram
  participant F as FileDialog/FilesPane [改]
  participant A as App.tsx [改]
  participant P as preload/api/ipc [改]
  participant S as UpdateService [改]
  participant B as UpdateBackend [未改]
  F->>A: onDirtyChange(dirty)
  A->>P: setBlockers({connectedTerminals, unsavedDrafts})
  P->>S: updates:setBlockers（zod 校验非负整数）
  Note over S: countdown 中有风险 → 停表并转 safety(install)
  S-->>A: updates:state safety
  A->>A: 挂载 SafetyDialog，聚焦「稍后」
  A->>P: confirmSafety() 或 later()
  P->>S: updates:confirmSafety / updates:later
  S->>B: downloadUpdate() 或 quitAndInstall(true,true)
  B-->>S: onDownloaded / onProgress / onError
  Note over S: safetyConfirmed=true 时下载完成后直接 installNow，不再倒计时
```

## 风险与未验证项

- 没有执行真实 GitHub Releases 下载、真实 NSIS 安装或真实退出自启：E2E 全部走 `CMDPOWER_TEST_UPDATE=1` 假后端；真实适配器接线未改，仍沿用 04 验证。未签名安装包仍可能被 Windows 提示或拦截。
- 本票未实现 06 的跨启动 `ready`/安装包缓存清理；`later()` 的「下次启动再提醒」在本票仅依赖下次启动重新检查发现 `available`，跨启动已下载待安装提示留给 06。
- E2E 真实 UI 覆盖本地终端安全框（下载与安装两种 next）、倒计时中重新连接终端、关闭终端无风险倒计时、本地文件未保存草稿触发；SSH 已连接终端与「SSH + 本地多个文件弹框同时 dirty」的独立 E2E 未新增，聚合/计数逻辑由同一 `tabs` 派生与按面板键机制覆盖，仍有组合未在真实 SSH fixture 下重复验证。
- 未重新执行 `pnpm build` 的 NSIS 打包；本票按票要求验证了 `electron-vite build` 与相关 E2E。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm test` | exit 0：55 files / 671 tests passed（stderr 有既有 node-pty `AttachConsole failed` 噪声，不影响退出码） |
| `pnpm typecheck` | exit 0 |
| `pnpm lint` | exit 0 |
| `pnpm exec electron-vite build` | exit 0 |
| `pnpm exec playwright test tests/e2e/updates-safety.spec.ts tests/e2e/updates-install.spec.ts tests/e2e/updates-check.spec.ts tests/e2e/settings-about.spec.ts tests/e2e/settings-nav.spec.ts tests/e2e/dialog-shell.spec.ts tests/e2e/file-preview-editor.spec.ts tests/e2e/files-local.spec.ts` | exit 0：29 passed（2.9m），其中 `updates-safety.spec.ts` 新增 5 条全部通过 |
| `git diff --check` | exit 0（无 stdout 错误） |

新增单测 `tests/unit/update-safety.test.ts` 9 条：风险首次确认→安全下载→直接安装且无倒计时、倒计时中风险转安全安装、稍后/手动重开、下载中出风险与清零、安全确认后计数变化不取消/关闭自动更新撤销、下载失败重试沿用标记、安装失败重试风险转安全、关闭自动更新合并 safety、重复/过期动作忽略。E2E `tests/e2e/updates-safety.spec.ts` 5 条：本地终端阻塞默认焦点稍后/关闭路径/稍后去重/再次确认直接安装、关闭终端无安全框倒计时、下载中编辑本地文件草稿触发、浅深主题三档尺寸无溢出、倒计时中新连接终端转安全框。
