## Why

连上服务器之后的动作是割裂的：想看清目录结构要另开一个 SFTP/GUI 工具，重复命令又只能靠记忆敲。现有客户端各有缺口——XShell 订阅制、FinalShell 重且卡、WindTerm 没有输入提示层、electerm 的文件面板不跟随终端 cwd。cmdpower 要做的是把「终端 + 远程目录面板 + 输入提示」放进同一个窗口、数据全留在本地的自用 SSH 工作台。

## What Changes

- 新建 Electron 桌面应用 **cmdpower**（首版面向 Windows，架构不绑平台）。
- **连接管理**：导入 `~/.ssh/config`、手动新增/编辑/删除主机、密码与私钥认证（含 passphrase）、首次连接确认主机指纹并落 `known_hosts`、凭据经 `safeStorage`（Windows DPAPI）加密后落盘。
- **终端**：xterm.js 6 多标签，每条标签一个真实 PTY（`xterm-256color`），支持窗口 resize 同步、回滚缓冲与搜索、选中复制/右键粘贴、有选中时 Ctrl+C 复制、无选中时发送 `^C`。
- **本地终端**：不连 SSH 也能开标签，直接在本机 PTY 里跑 shell（默认自动探测 `pwsh → powershell → cmd`，可在设置里指定路径与参数）；启动时没有标签会自动开一个。本地标签共用同一套终端交互，但不显示远端文件面板、不做目录跟随。
- **右栏文件面板**：懒加载远程目录树、跟随终端当前工作目录、双击打开/下载、拖拽与对话框上传、右键刷新/新建目录/重命名/删除；面板宽度可拖动并记住（默认 300px），刷新按「根目录 + 已展开目录」整树重读。跟随依赖远端 shell 上报目录变化（OSC 7），而这不是 shell 默认行为——MVP 采取 best-effort：每主机可配置一条连接后执行的初始化命令，由用户放入钩子；未启用时面板只做手动导航并显式标注「跟随不可用」，不猜测、不自动改动远端配置。
- **输入提示**：基于本机命令历史、当前主机已知路径、用户自定义片段生成 ghost text 候选；处于候选态时 Tab 接受，非候选态 Tab 原样透传给远端 shell（不抢远端补全）。
- 全新项目，无 BREAKING 变更。

## Non-goals

本次不做，但已在设计上留位置：命令面板（Ctrl+Shift+P）、多主机批量执行、端口转发、跳板机/ProxyJump 链、会话日志归档、系统资源监控、AI 命令辅助、远程小文件内联编辑、多窗口、局域网/云端同步、本地文件面板（本地终端只提供 shell，不浏览本机文件）。

## Capabilities

### New Capabilities

- `ssh-connection-management`: 主机清单（导入/CRUD）、认证方式、主机指纹校验、连接生命周期与通道复用、凭据加密存储
- `terminal-session`: 多标签会话、远端 PTY 字节流、尺寸同步、回滚与搜索、复制粘贴与 Ctrl+C 语义
- `remote-file-panel`: 右栏目录树懒加载、与终端 cwd 联动、文件预览/下载/上传、目录与文件的基础变更操作
- `input-hints`: 提示候选的来源与生成、显示与 Keyboard 交互（含 Tab 接受 / 透传规则）、开关与本地隐私

### Modified Capabilities

（无：仓库此前没有主 specs）

## Impact

- **代码**：全新仓库。`src/main`（Electron 主进程：SSH、SFTP、主机清单、凭据）、`src/preload`（白名单桥）、`src/renderer`（终端与文件面板 UI）。
- **依赖**：Electron 45 + electron-vite 6 + electron-builder 26、`ssh2` 1.17、`zod` 4、`node-pty` 1.1（预编译 N-API，本地终端用；不做 electron-rebuild）、`@xterm/xterm` 6.0（fit / webgl / unicode11 / search）。持久化为自写原子 JSON store——不引 `electron-store`（其 v12 只提供 ESM，与 CJS 主进程不兼容）。不引入 Python 运行时。
- **运行时与打包**：主进程独占 SSH 连接；渲染进程 `contextIsolation` + `sandbox`，无 Node 直通。产物为 Windows NSIS 安装包，首版不签名（用户需接受 SmartScreen 提示）。
- **安全面**：凭据不得明文落盘；主机密钥不匹配必须阻断并要求显式确认；渲染进程不得持有私钥或密码原文。
- **外部系统**：只与用户指定的 SSH 目标通信，无自有服务端、无遥测。
