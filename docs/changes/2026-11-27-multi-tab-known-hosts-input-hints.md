# 多标签、已知主机管理、面板生命周期与输入提示

| 项 | 值 |
|---|---|
| 日期 | 2026-11-27 |
| 规模 | N（新增 10 个源文件模块、8 个测试文件，跨主进程 / 预加载 / 渲染层） |
| 改动文件 | 修改：`src/main/index.ts`、`src/main/ipc.ts`、`src/shared/ipc.ts`、`src/preload/index.ts`、`src/renderer/src/api.ts`、`App.tsx`、`FilePanel.tsx`、`dialogs.tsx`、`styles.css`、`terminal/TerminalView.tsx`、`tests/fixtures/ssh-server.ts`、`tests/integration/sessions.test.ts`、`openspec/.../tasks.md`；新增：`src/renderer/src/{tabs.ts,TabBar.tsx,error-text.ts,path-history.ts,KnownHostsDialog.tsx}`、`src/renderer/src/hints/{line-model,decide-key,candidates,path-candidates,history-rules,controller}.ts`、`src/renderer/src/terminal/ghost-overlay.ts`、`src/main/store/history.ts`，以及对应单测与 6 个 e2e spec |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`pnpm test`（26 files / 259 tests）、`pnpm test:e2e`（8 specs）；未覆盖：真实 Linux 目标上的 vim/htop/IME、`~` 家目录接线、用户片段来源、滚动/缩放/字号下的虚影手测、干净环境安装包 |

## 改了什么

- 终端支持多标签：每标签独立 xterm 实例与 `SessionManager` 会话，同一主机共享一条 SSH 连接；标签栏可新建/切换/关闭/双击重命名。
- 文件面板按主机保留实例与浏览状态，只跟随活动标签的 cwd；断线时丢弃过期读取并提示，重连后按断开前的展开链恢复。
- 新增「已知主机」管理界面与 IPC（列 host/算法/指纹、二次确认删除），公钥变化时用固定错误码 `E_HOSTKEY_MISMATCH` 阻断并给出中间人风险文案。
- 生产环境由主进程 `session.webRequest` 注入 CSP，渲染进程的 Node 能力与 IPC 面收敛为 preload 白名单。
- 新增输入提示能力：回显对齐行模型 + 按键决策 + 命令历史/按主机路径候选 + 行内虚影（独立 DOM 覆盖层）+ 历史 JSONL 持久化与隐私规则。

## 影响面

- 直接调用方：
  - `src/renderer/src/App.tsx:285` 用 `hostIdsOf(tabs)` 决定面板实例；`:311` 渲染 `TabBar`；`:346-348` 向 `TerminalView` 注入历史/路径来源与提交回调。
  - `src/renderer/src/terminal/TerminalView.tsx:74` 创建 `HintsController`，`:81` 创建虚影覆盖层，`:92` 在 `attachCustomKeyEventHandler` 里优先询问提示层，`:183` 把解码后的输出喂给控制器。
  - `src/main/ipc.ts:307` `knownHostsList`、`:323-326` `historyList/historyRecord`（另有 `knownHostsRemove`、`historyClear`、`historyClearHost`）。
  - `src/main/index.ts:79` 注册 `onHeadersReceived` 注入 `PRODUCTION_CSP`（定义在 `:14`）。
- 间接影响：`FilePanel` 新增 `onPathsVisited` 上报浏览路径（`FilePanel.tsx` 的 `recordVisits`），供路径候选使用；`dialogs.tsx` 的主机对话框新增「已知主机」入口。
- 未确认的调用方：无（`grep -rn "TerminalView\|FilePanel" src/` 仅 App 两处使用）。

## 实现核心

1. **多标签状态抽成纯 reducer**：`src/renderer/src/tabs.ts` 的 `addTab/closeTab/activateTab/renameTab/setSession/setStatus/setCwd` 不碰 React，关闭活动标签时优先激活右侧邻居、同名主机标签自动编号；App 只负责把会话事件（`openSession` 结果、端口、cwd、断开）映射到 reducer。同一主机共享连接由既有 `SshPool.keyOf(user@host:port)` 保证，e2e 断言 `connectionsOpened === 1`。
2. **文件面板按主机挂载而非按会话挂载**：App 为 `hostIdsOf(tabs)` 里每台主机渲染一个 `FilePanel`，非活动主机用 `display:none` 保留内部状态；只有活动标签的 `cwd` 作为 prop 传入，因此非活动标签的 OSC 7 只更新 tabs 缓存。断线用 `sessionRef` 代次比对丢弃过期读取结果（`FilePanel.tsx`）。
3. **提示系统的信号只用回显对齐**：`hints/line-model.ts` 把「发出的可打印字符必须被远端逐字回显」作为可编辑态唯一证据，任何不符/超时/控制键/全屏切换都降级为未知态；因此密码输入、vim、Tab 改写都不会产生提示或入库。`hints/controller.ts:152` 的 `keydown` 只在这份状态与候选唯一性都成立时才拦截按键，并在 `:215` 用「整段重写 token」处理带引号路径。
4. **虚影不进 xterm 缓冲**：`terminal/ghost-overlay.ts` 是独立绝对定位 DOM，优先读 xterm 内部单元格尺寸、退化时离屏测量；按 `cursorX/cursorY - viewportY` 定位，按像素宽度截断，`onRender/onCursorMove/onScroll`/resize 后重算，滚动到光标不可见区域时隐藏。
5. **一个已踩过的平台坑**：渲染进程 → 主进程的 `MessagePort` 若在 `postMessage` 的 transfer list 里转移 `ArrayBuffer`，消息会静默丢失；输入改走结构化克隆（`TerminalView.tsx` 的 `sendInput` 注释），主进程 → 渲染进程的输出方向仍可转移。

## 架构（仅本次落点）

```mermaid
flowchart LR
  subgraph renderer
    App[App.tsx]
    Tabs[tabs.ts]
    TabBar[TabBar.tsx]
    TV[terminal/TerminalView.tsx]
    HC[hints/controller.ts]
    GO[terminal/ghost-overlay.ts]
    FP[FilePanel.tsx]
    PH[path-history.ts]
    KHD[KnownHostsDialog.tsx]
    ET[error-text.ts]
  end
  subgraph main
    IPC[main/ipc.ts]
    HS[store/history.ts]
    IDX[main/index.ts CSP]
  end
  App --> Tabs
  App --> TabBar
  App --> TV
  App --> FP
  App --> PH
  TV --> HC
  TV --> GO
  FP --> PH
  App --> KHD
  App --> ET
  HC --> HS
  KHD --> IPC
  IDX -.-> App
```

## 流程：一次键入到虚影

```mermaid
flowchart TB
  K[term.keydown] --> D{HintsController.keydown}
  D -- 不拦截 --> X[xterm onData]
  D -- Tab 接受 --> S[发送补全字节]
  X --> I[controller.input 记 send]
  I --> P[MessagePort 到 main]
  P --> R[远端回显]
  R --> O[TerminalView 解码输出]
  O --> C[controller.output 回显对齐]
  C -- 对齐且唯一候选 --> G[ghost-overlay.setText]
  C -- 回车且整行被回显 --> H[App.recordCommand → history.jsonl]
```

## 时序：Tab 接受唯一候选

```mermaid
sequenceDiagram
  participant U as 用户
  participant TV as TerminalView
  participant HC as HintsController
  participant M as 主进程/远端
  U->>TV: Tab keydown
  TV->>HC: keydown(event)
  HC-->>TV: consume=true, acceptHint
  HC->>M: postMessage 补全文本（无 \t）
  M-->>HC: output 回显
  HC->>TV: display.ghostText=null
```

## 风险与未验证项

- 输入侧放弃 `ArrayBuffer` transfer 后每次按键走结构化克隆；单次输入很小（<16ms 预算内），但 ADR 里「零拷贝」的说法不再成立，后续若要优化需先确认 Electron 版本行为。
- 回显对齐在「回车后立刻键入下一条命令、提示符晚于键入到达」时会把新行判为未知态（静默无提示）；e2e 用 200ms 等待绕开。真实人类键入速度下不触发，但极快粘贴后立刻输入可能丢提示。
- `~` 路径候选需要远端家目录（SFTP realpath），homeDir 尚未接线，当前不出候选；用户片段来源未做（依赖 6.4 设置）。
- 虚影只做过「出现/内容/消失」的 e2e 断言；滚动、窗口缩放、字号变更、中文输入、长命令折行后的像素贴合仍待手测；字体字号配置本身属 6.2。
- 已知主机/错误文案/安全基线的验证都在进程内 SSH 夹具上完成，未在真实 Linux 目标验证 vim/htop、中文 IME、tmux 嵌套。
- `tests/fixtures/ssh-server.ts` 的 shell 回声行为改为更接近真实 PTY（stty -echo 钩子、退格用 `\b \b`），`sessions.test.ts` 的固定 200ms 等待改为轮询，避免高并行度下的抖动。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm typecheck` | 退出码 0 |
| `pnpm lint` | 退出码 0 |
| `pnpm test` | 26 files / 259 tests passed（含 hints 91 + controller 16 + tabs 12 + path-history 5 + history-store 14 + error-text 5） |
| `pnpm test:e2e` | 8 specs passed：connect、tabs、known-hosts、panel-binding、security、errors、hints×2 |
| 关键断言 | 同主机 8 标签 `connectionsOpened === 1 / shells === 8`；`E_HOSTKEY_MISMATCH` 阻断后删除记录重新确认；CSP `img-src` 仅由主进程响应头拦截；`history.jsonl` 不含 echo-off 期间的输入 |
