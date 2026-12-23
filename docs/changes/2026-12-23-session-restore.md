# 会话跨重启恢复

| 项 | 值 |
|---|---|
| 日期 | 2026-12-23 |
| 规模 | N |
| 改动文件 | 新增：`src/main/store/session-state.ts`、`tests/unit/session-restore.test.ts`、`tests/unit/session-state.test.ts`、`tests/e2e/session-restore.spec.ts`；修改：`src/shared/ipc.ts`、`src/preload/index.ts`、`src/renderer/src/api.ts`、`src/main/ipc.ts`、`src/main/index.ts`、`src/renderer/src/tabs.ts`、`src/renderer/src/session/useSessionRuntime.ts`、`src/renderer/src/App.tsx`、`tests/unit/history-store.test.ts`、`tests/unit/metrics.test.ts`、`tests/e2e/hints.spec.ts`、`tests/e2e/terminal.spec.ts`、`tests/e2e/panel-resize.spec.ts`、`tests/e2e/security.spec.ts`、`README.md`、`GLOSSARY.md` |
| 验证 | 见文末「验证证据」；全量 e2e 结果见表 |

## 改了什么

重启 cmdpower 后，上次的会话清单原样回来：SSH / 本地标签、主机、自定义标题、分组、顺序、当前页。只自动重连上次的当前页（凭据可免交互取得时），其余 SSH 标签停在「已断开」等用户点「重连」；不恢复终端输出、cwd 和文件面板状态。上次把会话全关了就退出，下次保持空工作区；首次启动（没有快照）仍自动开一个本地终端。主机已不在清单里的标签保留并写明原因，没有重连入口。

快照是主进程数据目录下的 `sessions.json`（`schemaVersion: 1`，`snapshot: SessionSnapshot \| null`），不写任何凭据。

## 影响面

- 渲染入口 `App.tsx:86` 调用 `useSessionRuntime()`；空态提示改为 `hydrated` 之后才显示（`App.tsx:551`），会话条改为对 `closed/failed` 都显示、`missingHost` 不渲染「重连」按钮（`App.tsx:124-125`、`App.tsx:491`）。
- `useSessionRuntime` 的启动 effect 由「挂载即开本地终端」改为先读快照（`useSessionRuntime.ts:60-82`）；新增 hydrated 保存 effect（`useSessionRuntime.ts:85-96`）。
- 新 IPC 通道 `sessionState:get` / `sessionState:save`：`preload/index.ts:123-124` → `shared/ipc.ts:34-35` → `main/ipc.ts:501-510`。
- `IpcDependencies` 新增必填 `sessionState`（`main/ipc.ts:85`）：唯一生产调用方 `main/index.ts:93` 已传 `SessionStateStore`；两个只用部分 handler 的单测（`history-store.test.ts:202`、`metrics.test.ts:879`）补了不触发的桩。
- `registerIpc` 返回值新增 `flushSessionState`（`main/ipc.ts:236`、`:892`），`main/index.ts:129` 的 `before-quit` 先等它落完再退出。
- 纯函数新增于 `tabs.ts:220-306`（`snapshotOf`、`canAutoConnect`、`restoreTabs` 等），调用方只有 `useSessionRuntime`；未确认的其它调用方：全仓检索 `snapshotOf(`、`restoreTabs(`、`canAutoConnect(`。
- 既有 e2e 的适配：`hints.spec.ts`、`terminal.spec.ts`、`panel-resize.spec.ts` 共用同一 `userData` 且假定「每次启动都是全新本地终端」，现在会在 `beforeEach` 删除 `sessions.json` 保持原前提；`security.spec.ts:48-91` 的 preload 顶层白名单登记新增的 `getSessionState` / `saveSessionState`。

## 实现核心

1. **只存稳定字段的会话快照**（`tabs.ts:220` `snapshotOf`）：每条只取 `id / kind / host（仅 SSH，HostSummary 快照）/ title / group`，顶层加 `activeId`；`status / sessionId / detail / cwd / shellName / autoConnect / missingHost` 这类瞬态值一律不进快照。`restoreTabs`（`tabs.ts:249`）用最新主机清单重建：本地标签直接 `connecting` 开新 shell；SSH 只有当前页在 `canAutoConnect(host)` 为真时置 `connecting + autoConnect`。`canAutoConnect`（`tabs.ts:232`）对 `ssh-config` 主机看 `authKind === 'privateKey'`（这类主机 `hasStoredSecret` 恒为 `false`，否则私钥主机会被漏掉），手动主机看 `hasStoredSecret`。主机查不到时置 `failed` + `detail: '主机已不在主机清单中'` + `missingHost: true`。
2. **主进程单一写入者**（`session-state.ts:79` `SessionStateStore`）：`JsonStore` 原子写 + `.corrupt` 备份；`save()` 把写入串到 `pending` 链上，后发起的快照最后落盘，单笔失败不打断后续；`flush()` 等当前队列，等待期间追加的写入也一起等完（`session-state.ts:103` 循环比较 `pending`）。`normalizeSessionSnapshot`（`session-state.ts:46`）对快照做整体与逐条校验：非对象 / `tabs` 不是数组 → `null`（按没有快照，即首次启动），坏条目、重复 id、缺主机或主机字段非法的 SSH 直接丢弃，无效 `activeId` 归 `null`。文件级还要求 `schemaVersion === 1`（`session-state.ts:71-76`），缺版本号或未来版本同样当作没有快照。`null` 与 `{ tabs: [], activeId: null }` 是不同状态：前者自动开本地终端，后者保持空。
3. **先恢复、再保存，静默自动连**（`useSessionRuntime.ts:60-96`、`:145`、`:182`、`:240`）：启动只发起一次 `api.sessionState.get()`，读完前不写盘，`setTabs` 用函数式更新避免盖掉用户已建的标签；主机清单读取失败时退回快照里保存的主机信息（`useSessionRuntime.ts:72-76`），只有快照本身读不到才按首次启动处理，避免一次 `hosts:list` 失败把有效快照覆盖成单个本地终端。之后每次 `tabs` 变化比较 `JSON.stringify(snapshotOf(tabs))`，值不变不写，写失败清掉比较值等下次变化重试。`attempt(tabId, password?, silentAuto?)` 在 `silentAuto` 且收到 `E_AUTH_REQUIRED` 时把标签置回 `closed` 并清 `autoConnect`，不弹 `PasswordDialog`；自动尝试的调用点传 `tab.autoConnect === true`（`useSessionRuntime.ts:201`）。用户点 `reconnect` 清 `autoConnect`（`useSessionRuntime.ts:240`），此后缺凭据照旧弹框。`main/index.ts:129-134` 在 `before-quit` 里 `preventDefault()` 等 `flushSessionState()` 再 `app.quit()`，用 `quitFlushStarted` 防重入。

## 架构（仅本次落点）

```mermaid
flowchart LR
  RT["useSessionRuntime.ts\n启动恢复 / 保存 effect / attempt"]
  TB["tabs.ts\nsnapshotOf / restoreTabs / canAutoConnect"]
  API["api.ts\nsessionState.get / save"]
  PL["preload/index.ts\ngetSessionState / saveSessionState"]
  IPC["main/ipc.ts\nsessionState:get / save"]
  SS["main/store/session-state.ts\nSessionStateStore + normalizeSessionSnapshot"]
  IDX["main/index.ts\nbefore-quit flush"]
  FILE[("sessions.json")]
  RT --> TB
  RT --> API
  API --> PL --> IPC --> SS --> FILE
  IDX -. "flushSessionState()" .-> SS
```

## 流程

```mermaid
flowchart TD
  subgraph WRITE["写盘：会话清单每次变化"]
    A["useSessionRuntime.ts 保存 effect"] --> B["snapshotOf(tabs)"]
    B --> C{"与上次序列化结果相同?"}
    C -- "是" --> C1["不写"]
    C -- "否" --> D["api.sessionState.save\npreload → ipcMain sessionState:save"]
    D --> E["normalizeSessionSnapshot"]
    E --> F["SessionStateStore.save 串行队列"]
    F --> G[("sessions.json")]
  end
  subgraph BOOT["启动恢复"]
    H["启动 effect\n先读快照"] --> I{"snapshot 是?"}
    I -- "null（无快照/损坏）" --> H1["addLocalTab 首次启动兜底"]
    I -- "tabs: []" --> H2["空工作区，不补本地终端"]
    I -- "有标签" --> J["restoreTabs(snapshot, listHosts())"]
    J --> K["当前页 SSH 且 canAutoConnect → connecting + autoConnect"]
    K --> L["attempt(…, silentAuto=true)"]
    L --> M{"E_AUTH_REQUIRED?"}
    M -- "是" --> M1["已断开，不弹凭据框"]
    M -- "否" --> M2["照旧连接/失败"]
    J --> J1["其余 SSH 标签 closed，点重连才连；缺失主机 failed 无重连"]
  end
  G -. "新一次启动读取" .-> H
  H1 --> N["setHydrated(true) 后才开始写盘"]
  H2 --> N
  J1 --> N
```

```mermaid
sequenceDiagram
  participant R as useSessionRuntime.ts
  participant M as main: ipc.ts + session-state.ts
  participant T as tabs.ts
  participant S as SSH 会话（未改）
  R->>M: sessionState:get
  M-->>R: snapshot 或 null
  alt snapshot 有标签
    R->>M: hosts:list（未改的 IPC）
    M-->>R: HostSummary[]
    R->>T: restoreTabs(snapshot, hosts)
    T-->>R: TabsState（仅当前页 SSH 可自动连）
    R->>S: attempt() 当前页
    S-->>R: 成功 / 失败 / E_AUTH_REQUIRED
    Note over R: 静默自动尝试遇 E_AUTH_REQUIRED 只置 closed
  end
  R->>M: sessionState:save（之后每次清单变化）
  M->>M: 串行写入 + normalize
  M-->>R: ok
  Note over R,M: 正常退出时 main 的 before-quit 等 flush 后再 quit
```

## 风险与未验证项

- **强杀后已存凭据可能解不开**：e2e 实测，应用启动后几秒内被 `taskkill /T /F` 时，Electron 的 `safeStorage` 密钥可能尚未落盘，重启后 `decryptString` 抛错。此时本功能会在自动尝试收到 `E_AUTH_REQUIRED` 后静默退回「已断开」，点「重连」弹凭据框重新输入即可（`session-restore.spec.ts` 的「已存凭据解不开」用例与强杀用例都覆盖该回退）。这是既有凭据存储的局限，已记入 README 已知限制。
- 只恢复会话清单：终端输出、cwd、文件面板浏览/选中/搜索状态不恢复（非目标）。
- `silentAuto` 回退与正常自动连只在 Windows 11 验证（沿用仓库现状）。
- `before-quit` 等待的是主进程已收到的写入队列；若渲染层最后一次 `tabs` 变化尚未发出 IPC 就退出，理论窗口仍在。e2e「改名后立刻退出」覆盖了常见时序。
- 开发态 React StrictMode 的双跑沿用原有 `bootstrappedRef` 守卫，未单独做开发态 e2e（生产构建 e2e 已过）。

## 代码审查后的修正

- Standards 轴：无阻断级违规；按术语表把本轮新增说明与注释里的「存档」统一改成「会话快照」，`SessionsStore` 改名 `SessionStateStore` 与文件/通道命名对齐。`normalizeHost` 字段校验与既有 `HostSummary` 类型/`addHostSchema` 有重复，属判断项，未在本次审查循环里重构成共享校验源。
- Spec 轴：
  - 「主机清单读取失败会清掉有效快照」已修（`useSessionRuntime.ts:72-76`），并新增 e2e「主机清单读取失败：不清空已有会话快照…」（第 9 条）。
  - 「`schemaVersion` 未校验」已修（`session-state.ts:71-76`），单测覆盖缺版本号/未来版本。
  - 「`flush()` 不等待等待期间追加的写入」已修（`session-state.ts:103`），单测覆盖；另加「某一笔写入失败不打断队列」单测。
  - 「`before-quit` 等不到渲染层尚未发出的最后一笔」仍保留为已知残余窗口（见上）；本次不再扩大改动面去引入关闭握手。
  - 「写失败后下一次变化重试」的 hook 层逻辑仍只有实现没有专门单测；store 层的失败后恢复已有单测。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm typecheck` | 通过 |
| `pnpm lint` | 通过 |
| `pnpm test` | 通过：47 个测试文件 / 613 条测试（含新增 `session-restore.test.ts` 12 条、`session-state.test.ts` 11 条） |
| `pnpm exec electron-vite build` | 通过 |
| `pnpm exec playwright test tests/e2e/session-restore.spec.ts` | 通过：9 条（重启恢复清单与仅当前页自动连、输出不恢复、空清单保持为空、改名后立刻退出仍落盘、无凭据 ssh-config 主机不弹框、ssh-config 私钥主机自动连、已存凭据解不开时静默回退、强杀后恢复且当前页本地时不自动连 SSH、主机缺失与损坏快照回退、主机清单读取失败不覆盖快照） |
| `pnpm test:e2e` 全量 | 见下方「全量 e2e 收口」 |

### 全量 e2e 收口

- 第一轮 `pnpm test:e2e`：103 passed / 4 skipped / 7 failed。其中 4 条是本次行为变化暴露的既有用例前提失效——`hints.spec.ts` ×2、`terminal.spec.ts` ×1、`panel-resize.spec.ts` ×1 共用同一 `userData`，假定每次启动都是全新本地终端；已在三个 spec 的 `beforeEach` 删除 `sessions.json` 恢复原前提。`security.spec.ts` 1 条是 preload 顶层白名单需要登记 `getSessionState` / `saveSessionState`（已登记）。1 条是本次新增用例在整套负载下首次连接偶发失败（单独复跑与第二轮全量均通过）。
- 第二轮 `pnpm test:e2e`：**109 passed / 4 skipped / 1 failed（exit 1）**。唯一失败是 `hints.spec.ts:459`「本地终端多候选浮层…」在键入 `cand t` 后 10 秒内没等到候选浮层；该用例单独重跑、整个 `hints.spec.ts` 重跑均 7/7 通过，`session-restore.spec.ts` 8/8 通过。这属于 hints 在整套负载下的偶发时序（本次改动前已有同类偶发记录），本次没有改提示逻辑。未把全量跑成绿色，如实记录。
- 第三轮（代码审查修正后，新增第 9 条 e2e）`pnpm test:e2e`：**108 passed / 4 skipped / 3 failed（exit 1）**。失败为 `hints.spec.ts:459`（同一偶发）与 `theme-overlays.spec.ts:63`、`:231`（整套负载下 hover 背景色未命中，`theme-overlays.spec.ts` 本轮未改、也不在本次改动路径上）。随后单独复跑：`theme-overlays.spec.ts` 4/4 通过、`session-restore.spec.ts` 9/9 通过、`hints.spec.ts` 7/7 通过（本轮单独跑的 `hints.spec.ts -g "本地终端多候选浮层"` 也通过）。
- 结论：本次新增与触及的用例全部通过；全量套件在本机整套串跑时仍有既有偶发（hints 候选浮层时序、theme hover），未跑出一次全绿，如实记录。未通过增加 sleep 或放宽断言去「修」这些无关用例。
