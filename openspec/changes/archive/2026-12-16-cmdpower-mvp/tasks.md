## 1. 脚手架与壳层验证（先证伪再往下做）

- [x] 1.1 用 electron-vite 初始化 React + TS 项目（手动创建 CJS 主进程/预加载配置，不用交互式模板）；验证：`pnpm typecheck` 与 `pnpm exec electron-vite build` 均通过，产出 `out/main`、`out/preload`、`out/renderer`
- [x] 1.2 打包闭环：`electron-builder --win nsis` 产出安装包并能在新用户下安装启动；验证：`pnpm build` 在 `ELECTRON_BUILDER_BINARIES_MIRROR`/`ELECTRON_MIRROR` 指向 npmmirror 后成功产出 `release/cmdpower Setup 0.1.0.exe`（122 MB）；静默安装（`/S /D=...`）退出码 0 并创建开始菜单快捷方式，安装后的 exe 由 `tests/e2e/packaged.spec.ts` 启动（`app.isPackaged === true`、界面正常），静默卸载退出码 0 且安装目录与快捷方式被清除；新用户/双击开始菜单启动与「卸载后数据保留」的人工复核仍列在验收清单
- [x] 1.3 接入 `@xterm/xterm` + addon-fit/webgl/unicode11 到终端面板；验证：手测中文显示、中文输入法输入、Ctrl+V 粘贴、Ctrl+C 双义（有选中=复制、无选中=发中断）四条全过（自动覆盖：`tests/e2e/terminal.spec.ts` 验证中文经 MessagePort/UTF-8 完整显示；Ctrl+C 双义已验证——有选中时远端中断计数保持 0，无选中时收到中断；Ctrl+V 与剪贴板内容断言因当前自动化环境系统剪贴板不可用被跳过（产品已改用主进程 clipboard 桥接，待有交互式桌面时重跑）；中文输入法（IME）人工验收通过（验收清单 #2）；验收清单已全部通过（2026-12-16）
- [x] 1.4 安全基线：`contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、生产环境 CSP 走 `session.webRequest` 注入、preload 只暴露白名单；验证：`tests/e2e/security.spec.ts` 断言渲染进程里 `typeof require/process/module === 'undefined'`、`window.ipcRenderer` 不存在、`window.cmdpower` 只有白名单方法；CSP 生效由 `securitypolicyviolation` 证明（外部地址被 `connect-src` 拦下；`data:` 图片被响应头 CSP 的 `img-src 'self'` 拦下，而 index.html 的 meta 允许 `data:`，说明生产 CSP 来自主进程注入而非页面 meta）
- [x] 1.5 工程闸门：`pnpm lint`（eslint 9+ flat config + typescript-eslint；因 typescript-eslint 尚不支持 TS 7，TypeScript 锁 6.0.3）、`pnpm typecheck`、`pnpm test`（vitest）；验证：三条命令退出码 0（已实测 11 个用例通过），且故意引入类型错误/未使用变量时对应命令失败（已观察到 TS5102/TS2882 与 lint error 的失败输出）

## 2. SSH 打通

- [x] 2.1 建立协议级测试夹具：进程内 `ssh2.Server`（运行时生成 RSA 主机密钥、密码与 keyboard-interactive 认证、exec 与 shell 通道）；验证：`vitest` 在无外部服务下跑通「连上并执行命令」「错误密码被拒」「主机密钥可替换」三个用例（sftp 子系统由 2.2 的真实目标覆盖）
- [x] 2.2 准备真实 shell 验收目标（Docker 镜像或 WSL：装 vim/htop、`C.UTF-8`、预置 5000 与 20000 项目录、bash 启用 OSC 7 钩子）；验证：改用一台真实 Linux（CentOS Stream 9，bash 5.1）作为目标机，确认 `vim 8.2`、`htop 3.3`、`C.utf8` locale 可用；在 `/tmp/cmdpower-accept` 预置 `big-5000`、`big-20000`、`note.txt` 与指向祖先目录的 `link-loop` 软链；通过远端命令验证 `printf '中文\n'` 输出正常，并用 `bash --rcfile` + `PROMPT_COMMAND` 观察到 `\x1b]7;file://<host><path>\x1b\\` 序列（`tests/e2e/real-target.spec.ts` 的固定环境即为该目标机）
- [x] 2.3 错误码映射纯函数（`E_UNREACHABLE` / `E_PORT_REFUSED` / `E_AUTH_REJECTED` / `E_KEY_UNREADABLE` / `E_KEY_PASSPHRASE` / `E_METHOD_REJECTED` / `E_HOSTKEY_MISMATCH` / `E_UNKNOWN`）；验证：单测逐码一条，输入为 ssh2 的原始错误对象（8 个用例全绿）
- [x] 2.4 连接池最小能力：密码 / 私钥（含 passphrase）/ keyboard-interactive 多轮问答、回显关闭时遮罩输入；验证：集成测试对着 2.1 的夹具逐种认证成功（密码、私钥、交互式三个用例），错口令得到 `E_AUTH_REJECTED`
- [x] 2.5 主机密钥校验：`hostVerifier` 异步回调 + OpenSSH 格式 `known_hosts`（键规则 `port===22 ? host : "[host]:port"`）+ SHA256 指纹展示；验证：13 个单测覆盖解析/序列化/指纹/键规则/三种判定，3 个集成用例覆盖「未知主机询问一次后复用」「用户拒绝则不落盘」「已记录主机公钥变化直接阻断且不询问」（`HostKeyAlias` 尚未实现，随 3.1 的 ssh config 解析一并处理）
- [x] 2.6 实现 shell 通道 + `MessagePort` 绑定 + 端口交付协议（main → preload → `window.postMessage` → 主世界，校验 `event.source === window`）+ resize 合并上报；验证：`tests/e2e/real-target.spec.ts` 在真实 Linux 目标上跑通——vim 打开进入 alternate buffer 且文件内容可见、`:q!` 回到 normal；htop 进入 alternate、`q` 退出；窗口 resize 后 `__termSize` 变化并用远端 `stty size` 交叉验证尺寸同步；`yes | head -c 10000000`（10MB）在 DOM 渲染器下 126s 完成，期间输入的 `printf 'after-10mb'` 在输出结束后被执行，随后 `still-alive` 仍可响应（不丢字节、不断连）；「拖动窗口不抖动」为视觉项，用尺寸同步与不重复 resize 上报替代验证
- [x] 2.7 连接复用与释放：同主机开 3 个标签；验证：集成测试断言 3 次占用只建立 1 条连接、空闲超时才断开、空闲期内再次占用复用同一条连接；UI 层的 `netstat` 复核随 3.x 接线补做
- [x] 2.8 断线与重连；验证：playwright 用例在连接建立后调用 `dropConnections()` 断开，状态变「已断开」，点「重连」在同一窗口内恢复为已连接（原标签输出保留）

## 3. 连接管理

- [x] 3.1 解析 `~/.ssh/config`：`Include`（含 glob 与就地展开顺序）、多 Host 名展开、通配与 `Match` 只作默认值、`Host *` 参数继承、否定模式、引号与行内注释、`Key=Value`、`IdentityFile` 多值、`HostKeyAlias`；验证：13 个单测覆盖上述全部规则，含「`*` 不出现在清单」「`Host a b` 展开两条」「`Host *` 的 User 合并到具体主机」
- [x] 3.2 主机清单 UI：导入条目只读（仅可改别名）+ 自建条目增删改；验证：playwright 用例覆盖「导入主机可见并连上」「自建主机新增并连上」；导入条目界面上只提供「重命名」，连接参数无编辑入口；别名持久化由单测（重建实例后仍生效）覆盖
- [x] 3.3 凭据存储：`safeStorage` 加密写入、`isEncryptionAvailable()` 为假时拒绝保存、支持删除；验证：单测断言数据文件不含明文口令（7 个用例），删除主机连带清密文；playwright 用例实际走了「添加带密码主机 → 连接成功」这条加密存取路径（`isEncryptionAvailable` 为假的拒绝分支只有代码路径，未在测试里模拟）
- [x] 3.4 已知主机管理界面：列 `host/算法/指纹`、二次确认删除、删除后重连重走确认；验证：`tests/e2e/known-hosts.spec.ts` 覆盖「同一主机换钥 → 重连被 `E_HOSTKEY_MISMATCH` 阻断且提示中间人风险、无忽略入口 → 删除记录（确认文案含主机与指纹，落盘清空）→ 重连重新展示指纹 → 信任后写入新记录」；指纹计算沿用 known-hosts 单测
- [x] 3.5 连接失败与重连的 UI 呈现；验证：`tests/e2e/errors.spec.ts` 覆盖三条路径的可见文案与错误码一一对应（认证失败：`E_AUTH_REJECTED · 认证失败`，补正确密码后重连成功；端口无服务：`E_PORT_REFUSED`/`E_UNREACHABLE` + 端口被拒绝/无法连接；意外断开：显示「已断开」与「重连」，重连后历史输出仍在）；`tests/unit/error-text.test.ts` 断言 8 个固定错误码各有独立中文文案且不把底层异常字符串当文案

## 4. 右栏文件面板

- [x] 4.1 主进程 OSC 7 扫描器；验证：9 个单测覆盖完整序列、BEL 与 ST 两种结尾、跨块分片、逐字节喂入的多字节 UTF-8、百分号解码、其它 OSC 序列被忽略、未收完序列不泄漏
- [x] 4.2 每主机初始化命令（登录脚本）：可配置、连接后执行、UI 提供 OSC 7 钩子模板与一键复制；验证：设置对话框「每主机初始化命令」按主机保存并标明下次连接生效，`sessions.ts` 在 shell 打开后写入命令；`tests/e2e/settings.spec.ts` 断言「填入 OSC 7 钩子模板」后 textarea 含 `PROMPT_COMMAND`，且新标签连接后终端出现 `init-marker`（登录脚本已执行）；真实 Linux 上「填模板后 cd 触发面板跟随」仍待手测，OSC 7 链路本身由 connect/panel-binding 夹具钩子覆盖
- [x] 4.3 SFTP 目录枚举：`RemoteFs` 门面（列目录/stat/读写/建目录/改名/删除）+ 稳定错误码（NOT_FOUND/PERMISSION/FAILURE/UNSUPPORTED/EOF）；验证：11 个用例覆盖列目录排序与 `.`/`..` 过滤、空目录、stat 的大小与类型、文本读写、增删改、权限拒绝、路径不存在、5000 项目录 2 秒内枚举完且条目不丢
- [x] 4.4 目录树 UI：懒加载、虚拟滚动、节点状态（加载中/空/完成/无权限/失效）、隐藏文件开关、符号链接标注；验证：e2e 断言「连接后列出根目录、未展开时子项不出现、展开后才加载」；虚拟滚动由 `computeWindow` 纯函数实现，6 个单测覆盖顶部/中部/底部/空列表/非法行高/负滚动；节点状态、隐藏文件开关与链接标注在面板内实现（真实 5000 项目录的滚动帧率仍待人工验收）
- [x] 4.5 跟随状态机 + 面板归属：跟随/暂停/恢复，面板只跟随活动标签的主机，非活动标签只更新缓存，按主机保留状态；验证：`tests/e2e/panel-binding.spec.ts` 覆盖「同主机两标签各自 cwd，非活动标签上报只入缓存、切回后跟随」与「切到另一台主机再切回，面板实例与暂停/展开状态按主机保留」；`tests/e2e/connect.spec.ts` 覆盖跟随 → 手动浏览暂停 → 恢复
- [x] 4.6 上传与下载：进度、取消、同名冲突三选一、拖拽入面板触发上传；验证：集成测试覆盖「200KB 上传后远端内容一致、下载后本地内容一致、进度终值=总大小」「8MB 传输中途 abort 得到 E_SFTP_CANCELLED」；e2e 覆盖「选文件上传 → 再次上传触发同名冲突并选跳过 → 下载并校验本地内容 → 拖拽文件后列表出现该文件」
- [x] 4.7 文件变更操作：新建目录、重命名、删除（含非空目录与不可撤销提示）；验证：e2e 走通「新建目录 → 重命名 → 删除」，删除确认对话框包含完整路径；目录与文件分别走 rmdir / unlink，失败原因经稳定错误码回传
- [x] 4.8 断线/重连时面板生命周期；验证：`tests/e2e/panel-binding.spec.ts` 覆盖「断线后面板提示连接已断开、未完成读取结果被丢弃」与「重连后按断开前的展开链重新读取、暂停跟随状态保留」；读取过期判定由 `sessionRef` 代次比对实现
- [x] 4.9 多标签：标签栏（新建/切换/关闭/重命名）、每标签独立会话与滚动位置、同一主机的标签共享连接；验证：`tests/e2e/tabs.spec.ts` 覆盖 8 个标签同时存在、各自输入互不串（同一份输出只出现在自己的标签）、关闭 1 个后其余仍可交互、同主机只建 1 条连接（远端统计 `connectionsOpened === 1`、`shells === 8`）、新标签按可见区域真实尺寸开 PTY、标签栏 `overflow-x: auto`、双击重命名；`tests/unit/tabs.test.ts` 12 个用例覆盖增删切换/邻居激活/同名自动编号/cwd 隔离

## 5. 输入提示

- [x] 5.1 回显对齐模型：维护「期望回显」与「当前输入行」，回显不符或超时即进入未知态；验证：`tests/unit/hints-line-model.test.ts` 17 个用例覆盖 vim 场景（suspend）/密码不回显→超时未知态/远端改写→未知态/回车后恢复；`tests/unit/hints-controller.test.ts` 16 个用例验证未知态下不生成提示；`tests/e2e/hints.spec.ts` 用夹具的 `stty -echo` 钩子验证回显关闭期间不提示
- [x] 5.2 按键决策纯函数 `decideKeyAction(state, keyEvent)` + `sendSpy`；验证：`tests/unit/hints-decide-key.test.ts` 19 个用例覆盖按键矩阵（Tab 接受 / 多候选时 Tab 透传 / 光标不在行尾 / 空行 / Esc 不发送字节 / Enter 不隐式接受 / 列表展开时方向键不发送）；`tests/unit/hints-controller.test.ts` 用 sendSpy 断言接受/取消/导航路径实际发送字节里没有多余的 `\t`/`\x1b`；`tests/e2e/hints.spec.ts` 覆盖唯一候选 Tab 接受、多候选 Tab 交给远端、Esc 取消、Enter 不误接受
- [x] 5.3 候选来源与异步查询（命令历史全局、路径按主机、用户片段），唯一候选才算可接受候选，过期结果丢弃；验证：`hints-candidates.test.ts` 17 个用例覆盖来源合并/去重/排序/唯一性/过期丢弃；`tests/unit/history-store.test.ts` 14 个用例覆盖命令历史持久化；路径来源按主机隔离（`path-history.test.ts` 5 个用例）；用户片段来自 `settings.snippets` 并在 `hints.spec.ts`/`settings.spec.ts` 端到端验证（片段 `docker compose up -d` → 输入 `docker co` 出现虚影）；快速连续输入以 token+输入双校验丢弃旧结果（controller 异步用例）
- [x] 5.4 路径候选规则：仅参数位、仅 `/`、`~`、`./`、`../` 起首、目录补 `/`、含空格/元字符加引号；验证：`hints-path-candidates.test.ts` 25 个用例覆盖参数位/前缀种类/目录补斜杠/空格与元字符引号（含 `!` 转义）/相对路径不出候选；`hints.spec.ts` 端到端验证 `cd /var/lo`→`g/` 虚影与 Tab 接受、`cd /var/my`→`cd "/var/my app/"` 可执行结果、命令名位与相对路径不出候选；`~` 由主进程 SFTP `realpath('.')` 注入 homeDir（`fs:homeDir`），拿不到就不出候选；e2e 夹具未实现 realpath，故 `~` 的端到端未覆盖
- [x] 5.5 ghost text 覆盖层（独立 DOM overlay，不在 xterm 缓冲里写字）：按单元格度量定位，onCursorMove/onRender/onScroll/onResize 后重算；验证：手测滚动、缩放、改字号、中文输入、长命令折行后仍贴合光标，且不改变远端回显内容（已完成：`terminal/ghost-overlay.ts` 独立覆盖层，优先读 xterm 单元格尺寸、退化时离屏测量，超宽按像素宽度截断；`hints.spec.ts` 断言虚影出现/内容/接受后消失，并新增「滚动到历史后虚影隐藏、滚回底部恢复」用例（顺带修正 cursorY 需叠加 baseY-viewportY 的定位公式）；字号热生效后的列数变化由 settings e2e 覆盖。人工验收通过（2026-12-16，验收清单 #12）
- [x] 5.6 历史记录规则与隐私：默认不记（未被回显的输入一律不入库）、空格开头不记、暂停、清空、按主机清空；验证：`hints-history-rules.test.ts` 13 个用例覆盖五条规则；`tests/unit/history-store.test.ts` 14 个用例覆盖 JSONL 持久化、同主机同命令累加、清空与按主机清空、5000 行轮转、IPC 非法入参；`tests/e2e/hints.spec.ts` 断言 `stty -echo` 期间输入的 `secret-pass` 与空格开头的 ` echo quiet` 都不在 `history.jsonl` 里，而正常命令在

## 6. 终端体验与设置

- [x] 6.1 回滚缓冲（默认 5000 行、可配上限）与缓冲内搜索、清屏；验证：`settings-store.test.ts` 覆盖回滚上限持久化；`tests/e2e/settings.spec.ts` 覆盖「Ctrl+F 打开搜索 → 输入命中文本不显示未找到 → 清屏后缓冲区不再包含该文本」；搜索用 `@xterm/addon-search` 的 next/previous（高亮由 addon 负责，视觉效果待手测）；清屏只 `term.clear()`，不向远端发字节
- [x] 6.2 外观配置：字体族、字号、行高、主题、光标样式即时生效；验证：`tests/e2e/settings.spec.ts` 把字号改成 20 后断言已完成标签的可见列数减少（热生效 + resize 同步远端）；字体族/行高/主题/光标样式走同一 `applySettings` 路径并持久化到 `settings.json`（重启后读回），主题与光标为视觉项待手测
- [x] 6.3 关闭标签时若存在未完成传输则确认；验证：`tests/e2e/transfer-close.spec.ts` 通过 `CMDPOWER_TEST_TRANSFER_DELAY_MS` 让下载保持进行中，断言「关闭标签 → 弹确认 → 取消后标签保留且下载最终完成 → 无传输时关闭不再确认」；主进程按会话登记传输并提供 `session:hasTransfers`/`session:cancelTransfers`
- [x] 6.4 设置对话框：接受键（tab/right-arrow/ctrl-space/关闭）、提示总开关、候选上限、回滚上限、粘贴换行策略、跟随开关、历史管理入口、已知主机入口；验证：`tests/e2e/settings.spec.ts` 覆盖「提示开关热生效」「字号热生效」「片段与初始化命令保存」「重启后字号/片段保留」「已知主机入口」；历史清空/按主机清空在对话框内提供入口并调用已单测的历史 IPC；粘贴换行策略作用于 Ctrl+V 路径

## 7. 打包与整体验收

- [x] 7.1 打包配置：asar + `asarUnpack: ["**/*.node"]` + 排除 devDependencies + NSIS；验证：`pnpm build`（npmmirror 镜像）产出 NSIS 安装包；解析 `release/win-unpacked/resources/app.asar`：989 个条目中 devDependencies（typescript/vitest/playwright/eslint/electron-builder/vite/react 等）为 0，只含 `out/` + `package.json` + 生产依赖（ssh2/zod 及其依赖）；`tests/e2e/packaged.spec.ts` 验证 win-unpacked 与静默安装后的 exe 均以 packaged 模式启动；静默安装/卸载退出码 0，卸载后安装目录与开始菜单快捷方式清除（干净用户/真机安装仍建议按 `docs/acceptance-checklist.md` 复核）
- [x] 7.2 playwright 端到端覆盖核心链路：启动 → 连接夹具 → 开标签跑命令 → 展开目录 → 上传文件；验证：`pnpm test:e2e` 9 个 spec 全绿（connect 覆盖启动/导入与自建主机/连接/命令/展开/上传下载/拖拽/断线重连；tabs、panel-binding、known-hosts、errors、security、settings、hints×2 覆盖其余验收路径），连续多轮可重复运行
- [x] 7.3 手动验收清单：中文输入法、tmux 嵌套、20000+ 文件目录、长按方向键、断网重连、双标签并行输出、ghost text 对齐；验证：逐条记录结果到验收记录（`docs/acceptance-checklist.md`；真实目标机已自动覆盖 vim/htop、20000+ 目录、OSC 7 模板跟随、符号链接、10MB 输出、tmux 3.2a 分屏+detach、连续方向键、双标签并行输出（`tests/e2e/real-target.spec.ts`）；剩余人工项（中文输入法、物理长按方向键、断网重连、ghost text 视觉对齐）已全部通过（验收清单已通过，2026-12-16）
- [x] 7.4 使用说明：安装步骤（含 SmartScreen 说明）、导入 ssh config、OSC 7 钩子模板、提示的 Tab 规则与设置、已知限制；验证：新人按文档从零安装并连上一台服务器（`README.md` 已写入上述内容；人工按文档走查已通过（验收清单已通过，2026-12-16）


