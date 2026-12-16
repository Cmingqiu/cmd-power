## Context

仓库为空，本次从零建立 Electron 桌面应用。约束来自三方面：

- **平台**：目标机 Windows 11，Electron 自带 Chromium，无需外部 WebView 运行时；首版不签名，安装时会有 SmartScreen 提示。
- **无原生模块（本地终端例外，见 ADR-0017）**：凡需要 `electron-rebuild` 的依赖（`better-sqlite3`、`keytar`）一律不引入，否则打包链路从「一条命令」变成「带编译工具链的流水线」。本地终端需要真 PTY，唯一实际方案是 `node-pty`——选它的**预编译 N-API**版本，安装期不编译、不做 electron-rebuild，打包命令不变；`asarUnpack` 解包其预编译文件。ssh2 的两个 optional 原生加速（`cpu-features`、`nan`）**已被显式拒绝编译**（pnpm 侧拒绝 `ssh2`/`cpu-features` 的安装脚本），走纯 JS crypto。
- **单机运行**：不对外提供服务，因此不引入 HTTP 服务、鉴权层与多用户模型。

技术选型的论证过程见 `proposal.md` 与 `specs/`；本文只解释实现路径与关键技术决策。

## Goals / Non-Goals

**Goals:**

- 主进程是 SSH 连接、SFTP、凭据与持久化的唯一所有者；渲染进程只做 UI 与终端渲染，拿不到任何密钥材料。
- 终端字节流跨进程时零文本转换、零序列化，避免 UTF-8 撕裂与逐键开销。
- 输入提示的「行编辑态」判定有明确的三级信号与降级路径，降级时静默失效而不是错误补全。
- 所有持久化都是可人工检查的文本格式，且带 `schemaVersion`。
- 在没有真实服务器的情况下，用本机 OpenSSH 服务即可完成端到端验证。

**Non-Goals:**

- 不做 OSC 133 shell integration 注入（只预留解析位，P1 再做）。
- 不做会话录制、日志归档、多窗口。
- 不引入全局状态库（Redux/Zustand 之类），状态只在有限几个模块里维护。
- 不为 Linux/macOS 做构建验证（代码不写平台专有逻辑，但不承诺首版可用）。

## Decisions

### ADR-0001：桌面壳用 Electron，SSH 逻辑用 TypeScript

选 Electron 45 + electron-vite 6 + electron-builder 26，SSH 用 `ssh2` 1.17。

- **为什么**：壳层风险最低——剪贴板、拖拽真实路径、DevTools、多窗口、托盘都是原生能力，不需要跟 WebView2 的权限模型周旋；只有一套运行时，打包即 `electron-builder` 一条命令。
- **备选与放弃理由**：pywebview + Python 后端（安装包 30–50MB，但两套运行时、两套打包、shell 集成风险要靠实测逐条排除）；Tauri（本机无 `rustc`，且团队不写 Rust）；系统浏览器 tab（不是桌面应用，无法做窗口与托盘控制）。
- **可逆性**：终端协议与前端 UI 与壳无关，若日后换壳，前端代码不改。

### ADR-0002：进程边界与终端流传输

```text
+---------------- main (Node) ----------------+      +--------- renderer ---------+
| SshPool  ---- Session(Channel) ----\\        |      |                            |
| SftpService                        ||        |      |  TerminalPane (xterm.js)   |
| CredentialStore                    port1 <===MessagePort===> port2  onData()   |
| HistoryStore                       ||        |      |                            |
| Osc7Scanner  ---> cwd events ----->||        |      |  FilePanel / HintLayer     |
+------------------+-----------------||--------+      +-------------+--------------+
                   |                 ||                                 |
            ipcMain.handle <=========|========= ipcRenderer.invoke <----+
```

- 控制面（主机清单、SFTP、凭据、历史）走 `ipcMain.handle` / `ipcRenderer.invoke`，入参用 zod 校验；返回结构化错误码而非异常字符串。
- 数据面（终端字节、resize、退出事件）走 `MessageChannelMain` 建立的一对 `MessagePortMain`，字节以 `ArrayBuffer` 传输。**不用** `ipcRenderer.send` 逐块转发：那条路径会做结构化克隆与主线程排队，高频输出时是明确的性能瓶颈。
- preload 只暴露一组命名方法（`connect`、`openSession`、`resize`、`readDir`…）与事件订阅，`contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`。渲染进程不接触 `ssh2` 与 `fs`。
- **端口交付协议**（`MessagePort` 过不了 `contextBridge`，必须单独走一条路）：main 用 `webContents.postMessage('cmdpower:port', payload, [port1])` → preload 在 `ipcRenderer.on('cmdpower:port')` 里拿到 `event.ports[0]`，再用 `window.postMessage({ type: 'cmdpower:port' }, '*', port)` 转交给页面主世界 → 渲染进程在 `window.addEventListener('message')` 里取 `event.ports[0]` 并校验 `event.source === window`。这一步不扩大攻击面：端口只在主世界与 main 之间可用，仍未暴露 `ipcRenderer` 或任何 Node 能力。

### ADR-0003：字节流只在渲染进程解码

主进程除 OSC 7 扫描外不解码输出，字节原样交给渲染进程；渲染进程把 `Uint8Array` 直接喂给终端，由终端内部处理 UTF-8 分帧。输入方向由终端产出文本，编码为字节后走同一端口回传。

- **理由**：任何在 main 侧做 `Buffer.toString()` 的实现都会把跨批次的 UTF-8 字符切成乱码；而提前解码还会让「按字节透传」的兼容性（`\x1b` 序列、代理对）变复杂。
- **代价**：main 侧要额外做一次 OSC 7 的字节级扫描（见 ADR-0007），但只是滑窗匹配，成本可忽略。

### ADR-0004：行编辑态的判定（输入提示的核心）

判定的核心是**回显对齐**：远端把用户键入的字符原样回显，是「此刻处于会回显的行编辑态」唯一可靠的证据。

0. **回显对齐（第 0 级信号）**：每发出一个可打印字符，就期待远端在随后的输出里回显同一个字符。回显与期待一致 → 该字符记入「当前输入行」模型，维持「可编辑态」；出现任何不符（远端没回显、回显了别的内容、输出插到本行、`\r` 整行重绘、超时未回显）→ 立刻进入「未知态」。
1. **全屏程序**：`buffer.active.type === 'alternate'` → 关闭提示。vim/htop/less 由此直接排除。
2. **未知态**：提示静默，直到下一次回车并重新完成一次回显对齐。远端 Tab 补全改写、Ctrl+R 反向搜索、续行 `>` 都落在这里。

三项全部是「失败即静默」，所以最坏结果是「没有提示」，不会出现错误补全。

- **为什么第 0 级必须是回显对齐**：只记本端按键、不比对回显，在远端有自动补全、magic-space、整行重绘的机器上会让本地模型与真实命令行分叉，虚影文本变成错的——比没有提示更糟。而「我发的字符被原样回显了」这条成立时，行编辑态就是可靠的。
- **顺带解决历史隐私**：一行只有「每个字符都被回显过」才允许入库。不回显的输入（密码、验证码、`sudo -S`、`mysql -p`、`ssh-add`）一律不入库，不依赖任何提示符黑名单。
- **备选：OSC 133 shell integration**。更精确（能拿到提示符与命令的边界），但需要远端 shell 配合；解析器留钩子（检测到 `\x1b]133;` 即切精确模式，P1），MVP 不依赖它。

### ADR-0005：按键决策与 Tab 抢占

抢占点在 `attachCustomKeyEventHandler`：返回 `false` 表示不交给终端（不产生远端字节），我们主动写入补全文本；`true` 表示正常交给终端。

决策抽成纯函数 `decideKeyAction(state, keyEvent) → { consume, send?, acceptHint? }`，`state` 含「候选是否唯一、光标是否在行尾、行是否非空、接受键配置、候选列表是否展开」。所有 spec 场景（Tab 接受 / Tab 透传 / Esc 取消 / Enter 不误接受 / 方向键导航）都映射为它的单测用例。

- **只有唯一候选才能被 Tab 接受**：多候选时只展开列表、Tab 照常透传给远端。这条把「敲 `git ` 想补路径却被补成 `git status`」的破坏性场景挡掉——绝大多数真实补全都发生在多候选场景，Tab 本来就该交给远端。
- **断言要落在字节上**：`decideKeyAction` 的返回值给一个 `sendSpy` 记录实际发送的字节，测试断言「远端收到的字节里没有 `\t`/`\x1b`」而不是只断言布尔值。纯函数证明决策，spy 证明没有字节泄漏。
- 补全文本必须走与普通输入相同的发送路径，否则远端回显与本地模型会不一致。

### ADR-0006：主机密钥校验在单条连接内完成

ssh2 的 `hostVerifier` 既有同步返回布尔的形态，也有异步回调形态 `(key, verify) => void`——后者就是为交互式确认准备的。因此不需要「先探测再连接」：连接时就地回调，命中 `known_hosts` 直接 `verify(true)`；未命中则把算法与 SHA256 指纹交给界面，等用户确认后再 `verify(true/false)`。

`known_hosts` 存 OpenSSH 明文格式于应用数据目录，键规则与 OpenSSH 一致：端口为 22 时用 `host`，否则用 `[host]:port`（避免同一台机器的 22 与 2222 互相覆盖、误报中间人）；支持 `HostKeyAlias`。已记录主机的公钥不一致时**不覆盖**，直接 `verify(false)` 阻断连接，并在 UI 里提供已知主机管理（列出 `host/算法/指纹`、二次确认后删除，删除后下次连接重走确认流程）——不允许用户去手改文件。

- **为什么不用两步探测**：多一次往返、多一条错误路径，而且每次首连都会制造一次被服务器记录（甚至触发 fail2ban）的失败认证。
- **已纠正的事实**：初版设计写成「同步回调 → 两步探测」，是对该 API 记忆有误；实现前按 `@types/ssh2` 的实际签名纠正。

### ADR-0007：cwd 跟随用 OSC 7，且默认只做 best-effort

`\x1b]7;file://host/path\x07` 是唯一可靠的 cwd 信号，但**它不是 shell 的默认行为**：bash 要自己挂 `PROMPT_COMMAND`，zsh 要 `precmd`，Windows 的 cmd/PowerShell 从不发送。所以跟随功能不能假设它存在。

- **不自动改远端**：不写用户的 `~/.bashrc`、不注入 rcfile——连一台服务器就留痕不可接受。
- **给一条缝**：每主机可配置「连接后执行的初始化命令」（等价于 XShell 的登录脚本）。用户把一行钩子放进去即可：
  `PROMPT_COMMAND='printf "\033]7;file://%s%s\033\\" "$HOSTNAME" "$PWD"'`
  UI 给模板与一键复制，命令由用户自己负责。
- **没启用时不猜**：面板只响应手动导航并显示「跟随不可用」，不轮询 `pwd`、不嗅探 `cd` 文本。
- **扫描位置**：字节流经过 main，OSC 7 扫描放在 `ssh/osc7.ts`，命中后广播给渲染进程。
- **面板归属**：文件面板绑定「窗口 + 当前活动标签的主机」。同主机多标签共享面板，但只有**活动标签**的 cwd 事件驱动 UI；非活动标签的事件只更新该主机的缓存（当前路径、展开链、是否暂停跟随按主机保留）。切到另一台主机的标签时，面板换成那台主机的缓存状态。

### ADR-0008：持久化与凭据

- 主机清单、设置、主题：自写原子 JSON store（见 ADR-0014），不引 `electron-store`。
- 凭据：`safeStorage.encryptString()`（Windows 下由 DPAPI 支撑）得到密文，base64 后存入同一 JSON store 的 `secrets` 段。若 `safeStorage.isEncryptionAvailable()` 为假，则**拒绝保存**，只在本次会话内存中持有并提示用户——绝不降级成明文。
- 历史：命令历史全局一份 JSONL（每行带 `host` 标签），路径候选历史按主机分文件——同一命令在 A 机敲过也对 B 机有意义，而路径只在来源主机上成立。启动时加载进内存索引，超过上限按行数轮转。选择 JSONL 而非 SQLite 是为了绕开原生模块（见 Context 约束），万级历史用内存索引足够。
- 所有数据目录内容带 `schemaVersion`，升级时跑迁移函数；卸载保留数据，用户可手动清除。

### ADR-0009：SFTP 通道与目录枚举

每主机复用一条 SFTP 通道，不按操作新建。展开目录时枚举该目录全部子项并缓存结果，UI 侧用虚拟滚动渲染。**不做截断**：文件管理器在 20001 项的目录里静默藏文件不可接受，超过一次性渲染预算（20000 项）时改为「加载更多」分页，且必须在界面上标明还有未加载的条目。传输用流式管道 + 进度事件 + 可取消；拖拽上传通过 `webUtils.getPathForFile()` 取真实本地路径。

### ADR-0010：目录结构

```text
cmdpower/
  electron.vite.config.ts
  package.json
  tsconfig.json
  src/
    main/
      index.ts            应用生命周期、窗口创建
      ipc.ts              ipcMain.handle 注册表 + zod 校验
      ssh/pool.ts         连接池、known_hosts、指纹校验、初始化命令
      ssh/session.ts      shell 通道 + MessagePort 绑定 + resize 合并
      ssh/sftp.ts         目录枚举、上传下载、取消
      ssh/osc7.ts         字节流 OSC 7 扫描
      hosts/ssh-config.ts ~/.ssh/config 解析与合并
      settings.ts         设置读写与生效广播
      store/json.ts       原子 JSON 读写
      store/hosts.ts      主机清单 + safeStorage
      store/history.ts    JSONL 历史
    preload/
      index.ts            contextBridge 白名单 + port 交付
    renderer/
      App.tsx
      terminal/TerminalPane.tsx
      terminal/keymap.ts
      hints/decideKey.ts  按键决策纯函数
      hints/ghost-overlay.ts
      file-panel/FilePanel.tsx
      settings/SettingsDialog.tsx
      state/session-store.ts
  tests/
    unit/                 vitest：纯函数与协议
    e2e/                  playwright electron：启动、连接、列目录
```

### ADR-0011：性能预算

- 键入到字节发出 < 16ms：不引入队列，`onData` 直接 `postMessage`。
- 10MB 连续输出期间保持输入可响应：终端自己批处理绘制，UI 不为每个数据块触发组件重渲染。
- 5000 项目录枚举 < 1s，滚动不掉帧。
- 启动到窗口可交互 < 2s（冷启动）。

### ADR-0012：验证策略

- **单测（vitest）**：`decideKeyAction` 按键矩阵、OSC 7 扫描（含分片与多字节）、`~/.ssh/config` 解析（`Host *`/多 pattern/`Match`/`Include`）、历史记录规则、错误码映射、JSONL 轮转。
- **协议级集成（进程内 `ssh2.Server`）**：在测试进程里起 SSH 服务器，覆盖认证方式、通道、SFTP、错误码，以及「远端收到的字节里没有多余的 `\t`/`\x1b`」这类断言。不依赖外部服务，CI 可跑。
- **真实 shell 端到端（playwright electron）**：需要 Linux 目标——Docker 镜像（装 vim/htop、`C.UTF-8` locale、预置 5000 与 20000 项夹具目录、启用 OSC 7 钩子的 bash）。**Windows OpenSSH 的 cmd/PowerShell 不能当目标**：没有 vim/htop/`yes`/权限位，也不发 OSC 7。
- **手动**：中文输入法、长按方向键、`tmux` 嵌套、20000+ 文件目录、滚动后 ghost text 是否仍贴合光标。

### ADR-0013：渲染层用 React 19 + TypeScript

用 electron-vite 的 `react-ts` 模板；虚拟列表用 `@tanstack/react-virtual`；不引组件库，样式用 CSS Modules + 少量令牌变量。

- **为什么**：终端与 Electron 桌面端的技术示例以 React 居多，问题更容易查到；文件树与候选列表都需要虚拟滚动，`@tanstack/react-virtual` 够用。
- **备选**：Vue 3（中文文档与 Element Plus 生态更熟，架构上等价）。
- **不引组件库的理由**：界面只有标签栏、树、浮层、表单对话框四类，自绘比引入一整套主题体系更省。

### ADR-0014：主进程与预加载走 CJS，持久化自写 JSON store

- `package.json` 不声明 `type: module`：`sandbox: true` 的预加载脚本只能是 CommonJS，而 ESM 预加载要求关闭 sandbox。为保住 sandbox 这条安全基线，main/preload 统一输出 CJS。
- 由此不再引 `electron-store`：它 v12 起只提供 ESM，CJS 主进程拿不到。改为 `store/json.ts`（读 → 合并 → 写临时文件后 `rename` 原子替换），敏感字段外面再包一层 `safeStorage`。
- **代价**：没有现成的 schema 校验与迁移钩子；由 `schemaVersion` 字段 + 手写迁移函数补上。

### ADR-0015：ghost text 的渲染方式

xterm 6 没有「在缓冲里画不属于远端输出的文字」的 API：`IDecoration` 只能改单元格颜色，`write()` 会真正改动缓冲与光标（违反 input-hints 的「不得改变远端回显的内容与光标位置」）。所以 ghost text 是**独立于渲染管线的绝对定位 DOM 覆盖层**：

- 容器：`.xterm` 内追加一层 `pointer-events: none` 的 overlay，不参与 WebGL/DOM 渲染。
- 定位：单元格宽高用与终端相同的字体离屏测量一次（打开标签时、字体或字号变更时重测）；位置 = `cursorX * cellWidth`、`cursorY * cellHeight`，再叠加终端自身 padding。
- 重算时机：`onCursorMove`、`onRender`、`onScroll`、`onResize`、`onWriteParsed` 之后；状态不是「可编辑态」时立即隐藏（宁可闪一下，也不留错位的残留文字）。
- 折行：剩余文本超出当前行可用列数时只画到行尾，不推挤布局。
- 宽字符：CJK 按 2 单元格估宽；遇到测量不确定（混合字体、组合字符）就不画——不画比画歪好。

验收必须包含：滚动、窗口缩放、字号变更、中文输入、长命令折行之后 ghost text 仍贴合光标。

### ADR-0016：设置面

以下 MUST 需要 UI 才能落地，所以 MVP 必须有设置对话框（`renderer/settings/SettingsDialog.tsx`）：

接受键（tab / right-arrow / ctrl-space / 关闭）、提示总开关、候选数量上限、回滚行数上限、粘贴换行策略、字体/字号/行高/主题/光标样式、跟随 cwd 开关、每主机初始化命令、历史暂停/清空/按主机清空、已知主机指纹管理。

- 存储：`settings.json`（独立文件 + `schemaVersion`），与主机清单分开，便于备份与排障。
- 生效时机：除「初始化命令」在下次连接生效外，其余全部热生效到已打开的标签；设置项上要标明这一差别。

### ADR-0017：本地终端用 node-pty 预编译（「无原生模块」的唯一例外）

用户需要把应用当本地终端用，而 Windows 上真 PTY 只有 ConPTY（Win32 API），纯 JS 无法获得：`child_process` 管道不是 TTY（无回显、无行编辑、Ctrl+C 只能杀进程、vim/htop 不可用、resize 无效）。因此引入 `node-pty` 1.x，但限定在「不改变打包链路」的前提内：

- **选预编译 N-API 包**：`node-pty` 1.1.0 的 tarball 自带 `prebuilds/win32-x64`（`.node` + OpenConsole/winpty 辅助程序），N-API 不绑 Electron ABI；安装期不编译、不需要 VS Build Tools，`npmRebuild: false` 保持不变。pnpm 侧显式 `allowBuilds: node-pty: false`（不跑它的构建脚本，用 tarball 里的预编译，同时让 `pnpm install` 不因「被忽略的构建脚本」报错）。
- **打包**：`asarUnpack: ["**/*.node", "**/node_modules/node-pty/**"]`；`files` 排除 `**/*.pdb` 和其他平台的 prebuilds，运行时体积约 2MB。打包产物里必须实测能起本地 shell（`packaged.spec.ts` 覆盖）。
- **会话模型**：本地会话与 SSH 会话共用同一条 MessagePort 协议与收尾顺序（`SessionManager` 里 SSH/local 两条路径共用 `conclude`），没有连接池占用与 SFTP；`fsHomeDir` 返回本机家目录，目录类 `fs:*` 明确报 `E_SFTP_UNSUPPORTED`——文件面板只服务 SSH 标签。
- **不做的**：本地终端不显示远端文件面板、不做 OSC 7 目录跟随（PowerShell/cmd 默认不发）、不注入提示符钩子。vim/htop 等全屏程序只做手动验收（截图类断言在 CI 里不稳定）。
- **风险与回退**：ConPTY 要求 Win10 1809+；`pnpm dev` 从终端启动时，结束本地 shell 可能打印 `AttachConsole failed` 堆栈（功能不受影响，打包后无此噪音）。若预编译与未来 Electron 不兼容，回退方案是去掉本地终端能力并移除依赖，SSH 路径不受影响。

### ADR-0018：文件面板宽度与刷新语义

- **宽度可拖动**：`filePanelWidth` 持久化到 `settings.json`（默认 300，220~1200），渲染层再按窗口宽度夹到 `min(60vw, 1200)`；分隔条是 `role="separator"` 的可聚焦元素，pointer 拖动（rAF 节流）、方向键 ±16、双击复位。面板是否存在仍按「是否有 SSH 主机标签」判断，宽度只影响列宽。
- **刷新 = 整树重读**：读取集合是「根目录 + 当前所有已展开目录」，成功就地替换节点、失败只把该节点置错误态；不清空列表、不重置展开态，刷新后校准选中。与「连接/重连后恢复展开链」共用同一函数，避免两套读取逻辑漂移。
- **本地标签不渲染文件面板**：面板只在活动标签是 SSH 时显示；面板本身常挂载（逐主机 `display:none`），保证本地↔SSH 切换后展开链与暂停跟随状态不丢。

## Risks / Trade-offs

- **ssh2 维护节奏**（最后发版 2025-08）→ 全仓只有 `src/main/ssh/` 一层调用它，替换面收敛；真出问题时可自打 patch（单包、改动可控），不影响上层。固定精确版本号，升级需过端到端测试。
- **提示的行模型在复杂提示符下频繁降级**（powerlevel10k 等）→ 表现为「提示时有时无」但绝不误补全；先以 bash/zsh 默认提示符验收，P1 用 OSC 133 提升覆盖率。
- **未签名安装包** 触发 SmartScreen → 文档说明安装步骤；团队内部使用不做签名预算。
- **安装包 150MB+** → 接受；交付时用 NSIS + 不在生产包中带 devDependencies。本地终端引入 `node-pty` 后安装目录再多约 61MB（其中约 28MB 是 `.pdb`，打包时被 `files` 排除，产物只多约 2MB 的运行时文件）。
- **node-pty 是唯一原生依赖**（见 ADR-0017）→ 预编译 N-API 不绑 ABI，但 Electron 大版本升级后仍需跑一次打包冒烟；ConPTY 要求 Win10 1809+。
- **中文输入法 / 粘贴在 xterm 中的行为** 未在 Electron 下验证过 → 列为 tasks 里的第一个 spike，先证伪再往下走。
- **multiplex 单连接故障放大**：一条连接承载多个标签，连接层故障会一次性影响所有标签 → 连接池把「连接断开」作为事件广播给所有关联标签，重连时逐个标签重建通道，避免整窗卡死。
- **Electron 二进制下载**：`pnpm install` 不下载运行时，要到首次 `require('electron')` 才拉；国内直连 GitHub 会卡住 → 设 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`（本机已按此装好），README 里要写这一步。
- **依赖安装脚本**：`pnpm` 默认拒绝执行安装脚本，`pnpm-workspace.yaml` 里显式 `allowBuilds`：`ssh2: false`、`cpu-features: false`（走纯 JS）、`node-pty: false`（用 tarball 内预编译，不跑构建脚本）、`electron-winstaller: true`。

## Migration Plan

全新项目，无迁移。数据位于 `%APPDATA%/cmdpower`（JSON、JSONL、known_hosts），升级由 `schemaVersion` 驱动；回滚即安装旧版本，数据文件向后兼容只做增量字段。

