# cmdpower 终端工作台 UI 重构

## Overview

把 cmdpower 现有的「顶栏 + 扁平会话列表 + 终端 + 远端文件面板」换成单窗口一体化工作台：无标题栏，左侧「品牌标识 + 分组会话栏」，中间「单终端 + 轻量上下文栏 + 补全浮层」，右侧「项目文件面板」，底部「网络 / CPU / 内存」状态栏。视觉稿见 `docs/design/terminal-workbench-16x10@2x.png`（可交互查看 `docs/design/terminal-workbench.html`）。

本次保留 SSH / 本地终端 / xterm / 补全 / 文件传输的全部现有能力，只重构渲染层外壳，并补齐设计稿里目前为零的四块能力：会话分组、上下文栏的路径与 git 分支、文件面板的本地目录源、底部系统指标。落点是「换壳 + 补能力」，不是重写。

**与视觉稿的一处刻意偏差**：稿底部那块独立「输入卡」（pmeta + 语法着色 + 光标）不落地。输入始终留在 xterm 内（`readline`、密码提示、全屏程序、shell 补全语义不变），改为「xterm 内当前输入行整行底色高亮 + 候选浮层锚定在该行上方」；路径与分支只在上下文栏出现，不在输入区重复。原因是接管输入等于重写行编辑器并接管密码提示/全屏程序，与方案 A 的前提冲突。

## Context & Constraints

**现状（已逐项核对代码）**

- 技术栈：Electron 45 + React 19 + xterm 6 + electron-vite，纯 CSS（无 UI 框架）。
- `src/renderer/src/App.tsx`（761 行）同时承担外壳与全部会话生命周期：启动开本地标签、连接、凭据弹窗、OSC7 目录事件、MessagePort 接线、文件面板宽度拖拽、侧栏收起、Ctrl+Shift+B。
- `SessionSidebar.tsx`：扁平会话列表，行内两行（标题 + `user@host:port`），无分组；收起 = 整列隐藏；双击重命名。
- `FilePanel.tsx`：只服务 SSH，数据来自 SFTP（`RemoteEntryDto`），带虚拟滚动、跟随 cwd、新建/重命名/删除/上传/下载、隐藏文件开关、传输进度。
- 补全：`hints/` 走行内虚影（ghost text）；`decide-key.ts` 刻意约定「Enter 永不隐式接受候选」「多候选时 Tab 交给 shell」，并有单测锁定。
- 主进程：`ipc.ts` 注册全部通道；SSH 会话只在连接时执行一次 `initCommand`，**没有通用远端命令执行通道**；本地 PTY 同样接 `createOsc7Scanner`，但 pwsh/powershell 默认不输出 OSC7，所以本地 cwd 常常不可得。
- 设置：`SettingsStore` 持久化 `AppSettings`（含 `filePanelWidth`、`sidebarCollapsed`、字体主题等）；**标签页本身不持久化**，启动固定给一个本地终端。
- 资源：仓库当前无 `assets/`、无字体文件、无 logo 文件（品牌 SVG 由用户本轮提供）。
- 窗口：`BrowserWindow` 默认系统边框，1280×800，`autoHideMenuBar`。
- 测试：vitest 单测约 48 个文件；Playwright e2e 18 个 spec（含假 SSH 服务器、虚拟文件系统）。

**约束**

- 方案 A：保留 `src/main/ssh/*`、`src/main/local/*`、`src/renderer/src/terminal/*`、`hints/*` 的既有逻辑，只改外壳与新增能力。
- 不引入 UI 框架；样式用 CSS 自定义属性（设计令牌）+ 手写组件。
- Windows 优先（打包目标是 nsis），macOS 保持可运行。
- 视觉与交互以 `docs/design/` 的稿子为准：无标题栏、无全局搜索 / 头像 / 设置入口 / 工作区导航、1px 半透明描边、8px 网格、Inter + JetBrains Mono、强调色 `#3FBF9A`。唯一例外是上述「不接管输入」。
- 品牌资源原样内联（锁版用于左上角，方标用于终端水印），不改色。
- 不改变 `hints` 的按键语义约定（Enter 永不接受候选）。

**假设**

- 标签页不持久化 → 分组是「运行时状态 + 最近分组名持久化」，重启后分组按新会话重建。
- 本地 shell 默认不报 OSC7 → 上下文栏路径对本地会话允许降级（初始目录 → `~`），不阻塞。
- 远端 git 依赖在现有 SSH 连接上新增 exec 通道，属新增但低风险能力。

## Goals / Non-Goals

**Goals**

1. 单窗口、无标题栏的一体化外壳：品牌区 / 分组会话栏 / 单终端 / 文件面板 / 状态栏，视觉与 `docs/design/` 稿一致。
2. 会话分组：会话带分组字段，侧栏按分组聚合、分组可独立折叠、可切换、可关闭，选中态与状态点符合稿子。
3. 上下文栏：会话名、路径、git 分支、连接状态；与终端同底色、无分割线。
4. 文件面板按会话来源切换：SSH → 现有 SFTP 远端目录；本地 → 本机目录（新增本地 fs 能力），共用同一套 UI，并显示 git 状态单字符标记。
5. 状态栏：网络 RTT / CPU / 内存三项，按阈值着色，异常才用琥珀/珊瑚；本地会话的 RTT 显示 `—`。
6. 窗口：无边框 + 自绘三键（最小化/最大化/关闭），可拖拽、可缩放、双击最大化；侧栏与文件面板都能折叠成窄条。
7. 补全从「仅虚影」升级为「虚影 + 候选浮层」：↑↓ 移动高亮、**Tab 接受高亮项**、Esc 关闭、可鼠标点；**Enter 永远原样回车**（保留现有约定）。
8. 当前输入行有整行底色高亮（xterm 内），浮层锚定其上；不在终端底部另立输入卡。
9. 现有测试面迁移：单测补新逻辑，e2e 改选择器并新增分组 / 本地面板 / 状态栏 / 品牌区用例。

**Non-Goals**

- 不做多窗口、分屏、标签拖拽重排、会话持久化与恢复。
- 不做完整分组管理 UI（新建空分组、分组改名、删除分组）；分组随首个会话出现、空组自动消失。
- 不做全局命令面板 / 全局搜索 / 工作区导航。
- 不接管终端输入（无 composer 行编辑器，不改 readline / 密码提示 / 全屏程序）。
- 不改 SSH 认证、连接池、known_hosts、传输协议。
- 不做 macOS 原生交通灯（统一用自绘三键）。
- 不引入 Tailwind / shadcn / 任何 UI 框架。
- 不做主题切换（保留现有 `theme` 字段，本次只交付深色）。

**Anti-goals**

- 变成「好看但能力退化」：设置、主机管理、上传下载、跟随目录、隐藏文件任一不可达即失败。
- 中心区再出现多标签栏；侧栏出现分组与标签以外的功能模块。
- 蓝紫作为主色（品牌 logo 除外）。
- 终端输入延迟变差、resize 抖动、切标签丢内容。
- 靠大面积辉光/渐变撑视觉。

## Alternatives Considered

| 方案 | 摘要 | 结论 |
|------|------|------|
| A. 增量重构 renderer（选中） | 拆 `App.tsx` 外壳为新组件，保留会话/终端/提示逻辑；样式换令牌；主进程新增 local-fs / git / metrics / window 四块 | 终端与 SSH 接线零风险，e2e 迁移成本可控，符合现有测试文化 |
| B. 重写 renderer | 新目录新壳，复用 terminal/ 与 hints/ | 需重接 MessagePort、会话生命周期、resize，回归面最大；收益仅是代码更整齐，不划算 |
| C. 引入 UI 框架重做 | Tailwind + shadcn/Radix | 与现有手写控件/纯 CSS 风格冲突；玻璃与描边用原生 CSS 更直接；多一套构建与令牌体系 |

细分决策（讨论与 builder 复核后确认）：

| 决策点 | 选择 | 理由 |
|--------|------|------|
| 文件面板数据源 | 按会话来源切换（SSH→远端，本地→本机） | 保住 SSH 工作台定位，同时让本地会话有项目树，能还原设计稿内容 |
| 分组模型 | 会话上挂轻量分组字段（字符串） | 稿里侧栏只有分组和标签，无分组管理入口；轻量模型零管理成本 |
| 分组默认值 | `recentGroups[0] ?? (本地 ? 'Local' : host.name)` | 消除「自动按主机」与「用户手输」的歧义；可跨主机同组 |
| 状态栏指标 | 整机 CPU/内存 + SSH 会话 exec 往返 RTT | 桌面应用看整机更有意义；RTT 指向会话链路，天然穿过跳板 |
| 本地会话的 Network | 显示 `—`，不探测外网 | 不伪造数据；内网/无外网环境也不会给假指标 |
| 本地文件操作集 | 隐藏上传/下载，保留新建/重命名/删除/刷新/搜索/全部折叠 | 上传下载是 SFTP 语义，本地无对应动作 |
| 输入卡 | 不落地，改 xterm 内当前行高亮 + 浮层 | 接管输入等于重写行编辑器，与方案 A 冲突 |
| 完成键位 | Enter 永不接受；Tab 接受高亮项 | 保留 `decide-key.ts` 的刻意约定，Tab 从「唯一候选」扩展为「显式高亮」 |
| 本地 fs 权限边界 | 不做 root jail | 终端本身已有同等本地权限，jail 不提升安全边界；仍校验绝对路径/存在性/类型 |
| 文件面板头部 | 稿的 5 个操作；现有能力下沉右键菜单 + 底部状态条 | 两边的能力都保住，头部密度符合稿子 |

## Architecture

### 1. 外壳布局与视觉系统

窗口（frameless）内自顶向下：

```
workspace (flex, height 100%)
├── rail (252px | 折叠 56px)         品牌锁版 + 新建标签 + 分组列表 + 底部工具行
├── center (flex:1, min-width:0)
│   ├── ctxbar (46px)                名称 / 路径 / 分支 / 状态 / 文件面板开关 / 窗口三键
│   ├── terminal (flex:1)            xterm + 当前输入行高亮 + 终端水印
│   └── (浮层) CompletionPopover     绝对定位，锚定在当前输入行上方
├── files (292px | 折叠 40px)        项目名 + 五个操作 + 目录树 + 底部状态条 + 垂直调整手柄
└── statusbar (28px, 横贯整窗)        Network / CPU / Memory（右对齐）
```

设计令牌（`:root` CSS 变量，替换现有 `--bg/--accent` 那套）：

| 令牌 | 值 | 用途 |
|------|-----|------|
| `--bg-window` | `#0B0F14` | 窗口底 |
| `--bg-rail` | `rgba(18,23,29,.60)` + `backdrop-filter: blur(22px)` | 会话栏 |
| `--bg-center` | `rgba(11,16,21,.52)` | 终端区 |
| `--bg-files` | 同 rail | 文件面板 |
| `--bg-status` | `rgba(13,18,23,.72)` | 状态栏 |
| `--line` / `--line-strong` | `rgba(255,255,255,.055)` / `.085` | 1px 描边 |
| `--ink` / `--ink-2` / `--ink-3` / `--ink-4` | `#E4ECF2` / `#B9C5D1` / `#8B97A5` / `#6A7784` | 文字四级 |
| `--accent` / `--accent-d` / `--accent-l` | `#3FBF9A` / `#23866F` / `#72D8BC` | 强调 |
| `--ok` / `--warn` / `--err` / `--info` | `#6FCF9F` / `#DDB16E` / `#E2837A` / `#7FC0DA` | 语义 |
| `--r-window` / `--r-modal` / `--r-ctl` | 16 / 12 / 8 | 圆角 |

间距 8px 网格（4/8/12/16/24/32）；字体 Inter（打包 latin 子集 woff2 ≈48KB）+ 终端 JetBrains Mono（打包 ≈40KB，`fontFamily` 默认值改为 JetBrains Mono 优先，系统字体兜底，均为 OFL 许可）。

关键尺寸：rail 252 / 折叠 56；files 292 / 折叠 40；ctxbar 46；statusbar 28；分组头 28；标签行 29；文件行 25；窗口拖拽区 = rail 头部与 ctxbar 空白处（`-webkit-app-region: drag`，按钮加 `no-drag`）。

**终端主题**：xterm 主题换成稿子配色（背景 `#0A0E12`、前景 `#C9D6E2`、青绿光标、错误珊瑚、命令/参数/路径/开关四档前景色），在 `terminal/xterm.ts` 作为 `dark` 主题值。

**输入行高亮**：用 `terminal.registerDecoration({ marker, rows: 1, backgroundColor: 'rgba(255,255,255,.028)' })` 给当前输入行整行底色；marker 随提示符重绘更新，失焦/无输入时移除。浮层用 React 绝对定位，锚点取当前光标行在 xterm 视口内的坐标（`buffer.active.cursorY + viewportY`）。

**无边框窗口**：Windows/Linux `frame: false`，macOS `titleBarStyle: 'hidden'`；三键自绘在上下文栏最右侧（右上角是文件面板，没有位置留系统键）；双击拖拽区切换最大化；最大化状态由主进程推送驱动图标。

### 2. Renderer 组件结构

```
renderer/src/
├── shell/
│   ├── AppShell.tsx        外壳布局、折叠/宽度状态、快捷键、弹窗挂载
│   ├── rail/Rail.tsx       品牌头 + 分组列表 + 底部工具行（折叠/设置/主机）+ 折叠态
│   ├── rail/GroupBlock.tsx 分组头（名称/计数/折叠）+ 标签列表
│   ├── rail/TabRow.tsx     状态点 + 名称 + 关闭按钮；双击改名；右键菜单
│   ├── ContextBar.tsx      名称/路径/分支/状态 + 面板开关 + 窗口三键 + 拖拽区
│   ├── StatusBar.tsx       三项指标 + 阈值着色
│   ├── CompletionPopover.tsx 候选浮层（↑↓/Tab/Esc/点击）
│   ├── WindowControls.tsx  自绘三键
│   ├── Menu.tsx            通用右键菜单（会话行 / 文件行共用）
│   └── BrandLockup.tsx / BrandMark.tsx  两个品牌 SVG（原样内联）
├── session/
│   ├── useSessionRuntime.ts  从 App.tsx 抽出：连接、端口接线、凭据、关闭、重连
│   └── useTabs.ts            分组与标签的纯函数 reducers
├── files/
│   ├── FilesPane.tsx       面板容器（项目名 + 五操作 + 数据源切换 + 折叠 + 底部状态条）
│   └── TreeView.tsx        共用树渲染（虚拟滚动、展开、git 标记、选中、右键菜单）
└── (保留) terminal/ hints/ dialogs.tsx SettingsDialog.tsx KnownHostsDialog.tsx
```

`App.tsx` 收敛为「组装 + 弹窗 + 全局快捷键」，把会话生命周期搬进 `useSessionRuntime`，参数与返回值与原实现一一对应，禁止改变行为。

### 3. 主进程新增模块

| 模块 | 内容 |
|------|------|
| `main/localfs/index.ts` | `listDir/mkdir/rename/remove/homeDir`，复用 `fs/unique-name.ts`；校验绝对路径、存在性、类型；错误规整成现有 `IpcResult` |
| `main/git/index.ts` | 本地 `git -C <path> rev-parse/status --porcelain=v1 -z`（`execFile`，3s 超时，5s 缓存）；POSIX 路径规整；非 git 目录返回空 |
| `main/ssh/exec.ts` | 在池化连接上 `client.exec(cmd)` 拿 stdout/退出码（3s 超时）；供远端 git 与 RTT 探测使用 |
| `main/metrics/index.ts` | 2s 采样整机 CPU/内存；5s 探测 RTT（仅 SSH 会话：`exec ':'` 往返计时；本地会话 `null`）；`webContents.send('metrics:update')` |
| `main/window.ts` | 三键 IPC：minimize / toggleMaximize / close / isMaximized + `maximize`/`restore` 事件推送 |

## Components

| 组件 | 职责 | 依赖 | 对外接口 |
|------|------|------|----------|
| `AppShell` | 布局编排、折叠与宽度状态、快捷键、弹窗挂载 | useSessionRuntime、Settings、dialogs | —（根组件） |
| `Rail` | 品牌头、分组聚合渲染、底部工具行、折叠窄条 | groups/tabs 状态、BrandLockup、Menu | `onActivate/onClose/onNew/onRename/onMoveToGroup/onToggleGroup/onToggleRail/onOpenSettings/onOpenHosts` |
| `GroupBlock` | 分组头（名称/计数/折叠）+ 标签列表 | Group、TabRow | `onToggle`、`onActivateTab` |
| `ContextBar` | 会话名/路径/分支/状态 + 面板开关 + 窗口三键 + 拖拽区 | activeTab、gitStatus | `onToggleFiles`、`onWindowAction` |
| `StatusBar` | 三项指标与阈值着色 | metrics 事件 | — |
| `CompletionPopover` | 候选列表、模糊高亮、键盘导航、鼠标选择 | hints 候选视图 | `onPick(text)`、`onDismiss()` |
| `FilesPane` | 项目名、五操作、数据源（remote/local）、折叠、底部状态条 | FileSource、gitStatus、操作 IPC | `onCollapse`、`onResize` |
| `TreeView` | 目录树渲染（虚拟滚动、展开、git 标记、选中、右键菜单） | 数据源适配器、Menu | `onOpen/onToggleDir/onContextAction` |
| `Menu` | 通用右键菜单（键盘可达、点击外部关闭） | — | `items`、`onSelect` |
| `useSessionRuntime` | 连接/端口/凭据/关闭/重连/OSC7（行为与现 `App.tsx` 一致） | api、tabs | `tabs`、`attempt`、`close`、`reconnect`… |
| `useTabs` | 纯函数：加/关/切换/改分组/折叠分组/排序 | — | reducer 集合 |
| `localfs`（main） | 本机目录读写 | node:fs、unique-name | IPC |
| `git`（main） | 本地/远端 git 状态 | execFile、ssh exec | IPC |
| `metrics`（main） | CPU/内存/RTT 采样与推送 | node:os、node:net、ssh exec | IPC 事件 |
| `window`（main） | 无边框窗口控制 | BrowserWindow | IPC |

## Data Flow

1. **启动**：main 建无边框窗口 → renderer `AppShell` 挂载 → 读 settings/hosts/history → `useSessionRuntime` 按现逻辑建首个本地标签（分组默认 `Local`）→ 首帧即渲染壳与单会话。
2. **新建会话**：`+` → 会话选择弹窗（本地终端 / 主机列表 + 分组输入，默认 `recentGroups[0] ?? (本地 ? 'Local' : host.name)`）→ `addTab({group})` → 连接（沿用现流程）→ rail 按 `group` 聚合出新分组。
3. **上下文栏**：active tab 的 `cwd`（OSC7，本地降级为初始目录 → `~`）→ `git:status`（本地 execFile / 远端 ssh exec，按来源分流）→ `{branch, changeCount}` → ctxbar 渲染分支 pill；面板刷新按钮与 cwd 变化触发重取（500ms 防抖）。
4. **文件面板**：`FileSource` 由 active tab 决定 → remote 走现有 SFTP 通道；local 走 `localfs:listDir` → 统一映射为 `TreeEntry`（含 git 单字符标记）→ `TreeView` 虚拟滚动渲染。头部五操作：搜索（根内按需递归，深度/结果上限 500、可取消）、新建文件、新建目录、刷新、全部折叠；重命名/删除/上传/下载/隐藏文件/跟随在行右键菜单与底部状态条。
5. **指标**：main 每 2s 采样 CPU/内存、每 5s 探测 RTT（SSH only）→ `metrics:update` → `StatusBar` 按阈值着色（<50/50–150/>150ms，<70/70–90/>90%，<75/75–90/>90%）；本地会话 RTT 为 `null` → 显示 `—`。
6. **补全**：xterm 输入 → hints controller 产出候选 → 有候选时显示 `CompletionPopover`（虚影隐藏），↑↓ 移动高亮、Tab 接受高亮项、Esc 关闭、点击接受；Enter 始终原样送回 xterm。接受后整行重写仍走现有 `accept()` 路径。
7. **窗口操作**：拖拽区 `-webkit-app-region: drag`；三键调用 `window:*` IPC；main 回推最大化状态驱动按钮图标；双击拖拽区切换最大化。

## Data Model

```ts
// tabs.ts —— 新增字段（其余不变）
type Tab = { /* 现有字段 */; group: string }          // 默认见 Data Flow 2 的公式

// 设置新增（旧字段保留，语义调整）
type AppSettings = {
  /* 现有全部字段 */
  sidebarCollapsed: boolean        // 语义改为「折叠成 56px 窄条」（原为整列隐藏）
  filesCollapsed: boolean          // 新增：右侧面板折叠
  collapsedGroups: Record<string, boolean>   // 分组折叠状态（按分组名）
  recentGroups: string[]           // 最近使用分组，最多 8 个
  watermarkEnabled: boolean        // 终端品牌水印开关，默认 true
}

// 新增 DTO
type LocalEntryDto = { name: string; path: string; type: 'dir'|'file'|'symlink'|'other'; size: number; mtime: number; isHidden: boolean }
type GitStatusDto = { branch: string | null; changes: Record<string, 'M'|'A'|'D'|'U'|'R'> | null }
type SystemMetrics = { cpu: number | null; memoryUsed: number; memoryTotal: number; rtt: number | null; rttTarget: string | null }
type FileSource = { kind: 'remote'; sessionId?: string } | { kind: 'local'; root: string }
type TreeEntry = { name: string; path: string; type: 'dir'|'file'|'other'; isHidden: boolean; git?: 'M'|'A'|'D'|'U'|'R' }
```

无数据库变更；设置沿用 `SettingsStore` JSON，缺字段走 `DEFAULT_APP_SETTINGS`。

## API / Interface Changes

新增 IPC（沿用 `IpcResult<T>` 包装）：

| 通道 | 入参 | 返回 |
|------|------|------|
| `localfs:listDir` | `{ path }` | `LocalEntryDto[]` |
| `localfs:mkdir` / `rename` / `remove` | `{ path }` / `{from,to}` / `{path,kind}` | `null` |
| `localfs:homeDir` | — | `{ path }` |
| `git:status` | `{ source: 'local'\|'remote', path, sessionId? }` | `GitStatusDto` |
| `window:minimize` / `toggleMaximize` / `close` / `isMaximized` | — | `null` / `boolean` |
| `metrics:update`（main→renderer 事件） | — | `SystemMetrics` |
| `window:maximized`（main→renderer 事件） | — | `boolean` |

修改：`session:openLocal` 返回值追加 `cwd`（本地面板初始根与上下文栏降级展示）；`FilePanel` 拆成 `FilesPane + TreeView` 并接收 `FileSource`；`SessionSidebar` 被 `Rail` 取代删除；`hints` 增加候选视图导出（`list()` 返回文本 + 命中区间），不改变按键决策。

## Error Handling

- 本地目录读取失败 → 面板进入 `error` 态（沿用现有 `DirState` 模式），可重试；不弹全局错误。
- 远端 git / exec 超时或非零退出 → 视为「无 git 信息」，隐藏分支与标记，不报错。
- 本地非 git 目录 → 同上。
- 指标取不到（SSH 断开、exec 超时、系统 API 失败）→ 显示 `—`，颜色中性；采样失败不中断定时器；本地会话的 Network 恒为 `—`。
- 无边框窗口 IPC 失败（极少数平台）→ 三键降级为禁用态，不影响使用。
- OSC7 缺失（本地 pwsh 常见）→ 路径显示初始目录或 `~`，面板根目录取会话初始目录。
- 关闭会话仍有传输 → 保留现有确认弹窗逻辑。
- 文件搜索超时/被取消 → 保留已得结果并给出「未搜完」提示，不阻塞面板。
- 设置/主机弹窗出错 → 沿用 `describeFailure` 就地显示。

## Testing Strategy

**单元（vitest）**
- `useTabs` 纯函数：分组聚合/排序、加删改、折叠、关闭后激活邻居、空组消失、默认分组回退链。
- 指标格式化与阈值边界（49/50/150、69/70/90、74/75/90）。
- `git --porcelain` 解析（M/A/D/U/R、`??`、`-z` 分隔、含空格路径）。
- `localfs` 路径校验与错误映射；`FileSource` 适配器（同一 UI 输入两源）。
- 指标采样器：注入假时钟与假 `os/net/exec`，验证采样窗口、SSH-only RTT、超时降级。
- hints 候选视图：列表/高亮区间/上限；**回归锁**：Enter 不接受、多候选 Tab 交给 shell 的既有行为不变。

**E2E（Playwright，沿用假 SSH 服务器）**
- 迁移现有 spec 选择器（session-sidebar → rail、tabs、panel-binding/refresh/resize；`panel-resize` 对「六个按钮」的断言改为五个操作按钮）。
- 新增：分组聚合与折叠、会话改分组、本地文件面板（新建/删除/折叠全部）、git 标记渲染、状态栏三项与阈值颜色（本地会话 Network 为 `—`）、品牌锁版存在、无顶栏断言（`.titlebar` 不存在）、窗口三键可见且可点。

**手工验收**
- 与 `docs/design/terminal-workbench-16x10.png` 并排比对（1920×1200），逐项确认视觉差异只有「底部无输入卡」。
- 键盘全链路：Tab 走查、↑↓ 选择、Esc、Enter 原样回车、Ctrl+,、Ctrl+Shift+B。
- 大文件目录滚动、SSH 断线重连、resize 拖拽、最大化/还原、多显示器缩放 125%/150%。

## Risks / Trade-offs

| 风险 | 影响 | 缓解 |
|------|------|------|
| `App.tsx` 拆壳回归（会话/端口/焦点） | 高 | 先抽 hooks 并保持现有单测全绿，再换 UI；每阶段可运行 |
| e2e 选择器大面积失效 | 中 | 先补 `data-testid` 再改 DOM；迁移按 spec 分组提交 |
| 本地 cwd 不可跟踪 | 中 | OSC7 优先，降级到初始目录/`~`；文档标注限制 |
| 远端 git / RTT exec 增加连接压力 | 中 | 3s 超时、5s 缓存、仅活动 SSH 会话触发、失败静默 |
| 无边框窗口的拖拽/吸附/最大化行为平台差异 | 中 | 统一三键 + 双击最大化 IPC；Windows 为主验收，macOS 冒烟 |
| 文件搜索在远端大目录上变慢 | 中 | 深度/条数上限、可取消、结果流式追加 |
| 指标采样开销 | 低 | 2s/5s 节流、短超时、采样线程轻量 |
| 品牌蓝紫与青绿主色的视觉冲突 | 低 | 品牌只出现在锁版与水印，面积极小；水印 8% 且可关 |
| 稿子输入卡不落地造成的视觉差异 | 中 | 明确记录为唯一偏差；手工验收按此口径比对 |

## Migration & Rollout

无数据迁移，设置新增字段走默认值。分三阶段，每阶段独立可运行、可回滚：

- **P1 外壳**：令牌层 + AppShell/Rail/ContextBar/StatusBar/品牌 + 无边框窗口与三键 + 设置/主机入口迁到 rail 底部 + 当前输入行高亮；此时文件面板仍为远端 SFTP 形态。
- **P2 文件面板**：`FileSource` 抽象 + `localfs` + `git`（本地/远端）+ 树视图 git 标记 + 搜索/全部折叠 + 右键菜单 + 折叠/拖拽 + 底部状态条。
- **P3 收尾**：指标采集与状态栏联动、补全浮层、水印、微动画与键盘可达性收尾。

回滚：按阶段 revert；设置新增字段向后兼容（老版本忽略未知字段）。

## Open Questions

无。复核提出的 8 个规划阻塞点均已裁定并写入上文：

| # | 问题 | 裁定 |
|---|------|------|
| 1 | 稿中输入卡是否接管输入 | 不接管；改 xterm 当前行高亮 + 浮层，且去掉 pmeta（路径/分支只在上下文栏） |
| 2 | 文件面板头部取稿还是取现有 | 头部五个操作按稿；现有能力下沉右键菜单 + 底部状态条 |
| 3 | 浮层展开时 Tab/Enter 归谁 | Enter 永不受；↑↓ 移高亮、Tab 接受高亮项、Esc 关闭、可点击 |
| 4 | 分组默认值 | `recentGroups[0] ?? (本地 ? 'Local' : host.name)` |
| 5 | 重命名与改分组入口 | 双击重命名 + 行右键（重命名/移动到分组/关闭） |
| 6 | RTT 在跳板/受限网络下的口径 | SSH 会话用 exec 往返（穿跳板）；本地会话不探测、显示 `—` |
| 7 | 本地 fs 是否 root jail | 不做；终端已有同等权限，仍做参数校验 |
| 8 | 品牌与字体资源 | logo 原样内联；打包 Inter + JetBrains Mono（OFL，latin 子集） |
