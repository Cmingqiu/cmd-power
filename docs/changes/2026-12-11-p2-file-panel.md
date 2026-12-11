# P2 文件面板：双源数据、git 标记、搜索与折叠

| 项 | 值 |
|---|---|
| 日期 | 2026-12-11 |
| 规模 | N（新增主进程 `git` 能力与 SSH exec 通道，渲染层文件面板整包重构，跨 20+ 文件） |
| 改动文件 | 新增 `src/main/git/{parse,status}.ts`、`src/renderer/src/files/*`（11 个）、`docs/changes` 外无其它产物；修改 `src/main/{ipc,localfs/index}.ts`、`src/main/ssh/sessions.ts`、`src/preload/index.ts`、`src/renderer/src/{App,api,file-panel-width}.tsx`、`src/renderer/src/shell/{ContextBar,Menu}.tsx`、`src/renderer/src/styles/{files,ctxbar}.css`、`src/shared/ipc.ts`；删除 `src/renderer/src/FilePanel.tsx`；测试 20+ |
| 验证 | 已通过 `pnpm typecheck`、`pnpm lint`、`pnpm test`（41 files / 450 tests）、`pnpm exec electron-vite build` + `pnpm exec playwright test`（35 passed）。未覆盖：`real-target.spec.ts`（需真实 SSH 目标）、`packaged.spec.ts`（需打包安装器） |

## 改了什么

文件面板从「只服务 SSH 的单一 SFTP 树」变成按活动会话来源切换的双源面板：SSH 会话看远端目录，本地会话看本机目录，两者共用 `FileSource` 适配器、`TreeView`、右键菜单与五操作头部；新增 git 标记（树行 `M/A/D/U/R`）与上下文栏分支 pill；头部搜索改为可取消的递归搜索；面板可折叠成 40px 窄条。新增 `SessionManager.exec` 作为唯一远端执行入口，供 git 与后续 RTT 复用。

## 影响面

- **IPC 契约**：`src/shared/ipc.ts:176-191` 新增 `GitMark` / `GitStatusDto` / `GitStatusInput`；`IPC.gitStatus`（`src/shared/ipc.ts:52`）、`IPC.localFsWriteFile`（`src/shared/ipc.ts:46`）。preload 白名单相应增加 `api.git.status`（`src/preload/index.ts:148`）与 `api.localFs.writeFile`（`src/preload/index.ts:140`）。
- **`SessionManager`**：仅新增 `exec`（`src/main/ssh/sessions.ts:257`）与 `ExecError`（`src/main/ssh/sessions.ts:63`），既有 `open/openLocal/remoteFs/homeDir/close` 逻辑未改。
- **`localfs`**：新增 `writeFile`（`src/main/localfs/index.ts:101`）与错误码 `E_LOCALFS_EXISTS`（`src/main/localfs/index.ts:11`）；既有 list/mkdir/rename/remove 行为不变。
- **渲染层**：`App.tsx` 的挂载点从 `FilePanel` 换成 `FilesPane`，并新增本地根解析（`src/renderer/src/App.tsx:181`）、git 状态接线（`src/renderer/src/App.tsx:400`）、面板折叠列宽（`src/renderer/src/App.tsx:412`）。`ContextBar` 新增可选 `branch` prop（`src/renderer/src/shell/ContextBar.tsx:21`）。
- **面板宽度**：上限从「60vw / 1200」改为「工作区一半 / 480」，默认 292（`src/renderer/src/file-panel-width.ts:7`、`src/shared/ipc.ts:292`）；这是与设计稿 `docs/design/terminal-workbench-16x10@2x.png` 的一致性修正，`panel-resize` e2e 的镜像断言同步更新。
- **e2e 选择器**：`.file-pane__host` / `.file-row` / 按钮名 → `files-pane` / `tree-row-<path>` / `menu-*` / `files-status-*`，涉及 `connect`、`hints`、`local-terminal`、`panel-*`、`real-target`、`tabs`、`transfer-close`。
- **行为变化**：本地标签现在显示本机目录面板（此前整块隐藏），`local-terminal.spec.ts:103`、`panel-resize.spec.ts:90` 的旧断言已按新规格改写。
- 未确认的调用方：`src/main/ssh/sessions.ts` 的 `exec` 目前只有 `src/main/git/status.ts:148` 使用；`grep -n "\.exec(" src` 确认无其它调用点。

## 实现核心

1. **git 变更键在主进程换算成「相对面板根」**（`src/main/git/status.ts:54`）。git 输出相对仓库根，而面板根可能是 `/`（远端）或会话启动目录（本地）。最初尝试把仓库根回传给渲染层换算，但 Windows 上同一目录存在长路径与 8.3 短路径（`ADMINI~1`）两种写法，跨进程比较绝对路径前缀会静默失配；改为在主进程 `realpath` 归一后一次算清，渲染层只做字符串查表（`src/main/git/status.ts:76`）。
2. **数据源令牌防串台**（`src/renderer/src/files/guard.ts:11`）。切会话/重连后旧请求晚到必须丢弃：令牌是 `kind + sessionId + root`（`src/renderer/src/files/FilesPane.tsx:91`），且必须在渲染期用 `useDerivedState` 生成，不能放 effect 后写 ref——App 每帧重建数据源对象，effect 晚于异步读取发起，会把同帧结果误判为过期（踩过后树永久空白）。
3. **远端 search 与本地 search 共用语义、各自实现**：远端骨架 `src/renderer/src/files/search.ts:34`（BFS、8 层、500 条、取消保留已得、单层失败跳过），本地 `src/renderer/src/files/source-local.ts:46` 同口径但走 `api.localFs`。两处上限常量统一为 8 / 500。
4. **`SessionManager.exec` 只关通道不碰会话**（`src/main/ssh/sessions.ts:257`）：ssh2 的 `exit` 可能先于 `data` 到达，因此以 `close` 为准 resolve，退出码取 `exit`；超时同时兜住「定时器先到」与「exec 回调后到」两种顺序，会话与 shell 通道不受影响（`tests/integration/sessions.test.ts:267` 验证超时后仍可输入）。

## 架构

```mermaid
flowchart LR
  subgraph main[主进程]
    LF["localfs/index.ts<br/>listDir/mkdir/writeFile/remove"]
    GS["git/status.ts<br/>localGitStatus/remoteGitStatus"]
    SM["ssh/sessions.ts<br/>SessionManager.exec [新增方法]"]
    IPC["ipc.ts<br/>git:status / localfs:*"]
  end
  subgraph renderer[渲染层]
    API["api.ts"]
    PI["files/pane-input.ts<br/>paneInputFor 选源"]
    FP["files/FilesPane.tsx"]
    TV["files/TreeView.tsx"]
    UG["files/use-git-status.ts"]
    CB["shell/ContextBar.tsx"]
  end
  GS --> IPC
  LF --> IPC
  IPC --> API
  API --> PI
  PI --> FP
  FP --> TV
  UG --> FP
  UG --> CB
  SM -. "client.exec [未改通道]" .-> GS
```

## 流程：切换会话时的数据源换代

```mermaid
sequenceDiagram
  participant Tab as 活动标签
  participant App as App.tsx
  participant Pane as FilesPane
  participant Guard as guard.ts
  participant Src as FileSource
  Tab->>App: 切换会话（local/ssh）
  App->>Pane: paneInputFor(tab, sessionId, localRoot)
  Pane->>Guard: enter(kind+sessionId+root)
  Guard-->>Pane: 新令牌
  Pane->>Src: list(root)
  Src-->>Pane: 条目（旧令牌返回时被丢弃）
  Pane->>Pane: 渲染 markedRows（git 标记注入）
```

## 风险与未验证项

- **`real-target.spec.ts` 未跑**：需要真实 SSH 目标，本次只迁移了选择器（`activePanel`、`tree-row-*`、`.file-row--other`），未在真实主机上验证远端 git 与搜索。
- **`packaged.spec.ts` 未跑**：需要 NSIS 打包产物。
- **远端新建文件**复用 `fs:uploadBytes` 写零字节内容（`src/renderer/src/files/source.ts:78`），远端重名时按 `conflict: 'skip'` 静默跳过——面板不会提示「文件已存在」，与本地 `E_LOCALFS_EXISTS` 的报错口径不一致。
- **远端搜索无硬超时**：只有深度 8 与 500 条上限，超大目录靠用户取消；未引入硬超时以避免额外取消语义。
- **本地跟随恒不可用**：本地 shell 不上报 OSC 7，状态条固定显示「跟随不可用（本地 shell 未上报目录）」。
- **git 查询路径**：远端取 OSC 7 上报的 cwd，未上报时不查询（不显示分支与标记）；本地取面板根。
- 面板宽度上限收窄到 480 后，超大屏用户无法再拉到 1200；这是与设计稿对齐的有意取舍。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm typecheck` | 通过（exit 0，无输出） |
| `pnpm lint` | 通过（exit 0，无输出） |
| `pnpm test` | 41 files / 450 tests 通过 |
| `pnpm exec electron-vite build` | 通过 |
| `pnpm exec playwright test connect errors hints host-form known-hosts local-terminal panel-binding panel-refresh panel-resize rail security settings shell tabs terminal transfer-close files-local files-search git` | 35 passed（2.0m），退出码 0 |
| 新增单测 | `git-parse`(9) `git-status`(11) `git-remote`(15) `git-marks`(18) `file-source`(31) `file-source-local`(21) `files-search`(11) `localfs` 增 3 |
| 新增 e2e | `files-local`(1) `files-search`(2) `git`(3) |

