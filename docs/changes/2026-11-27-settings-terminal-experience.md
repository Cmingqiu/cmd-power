# 设置对话框、终端体验与登录脚本

| 项 | 值 |
|---|---|
| 日期 | 2026-11-27（当天第二批次） |
| 规模 | N（新增设置存储/设置对话框，跨主进程设置与 SFTP、渲染层外观/搜索、关标签确认） |
| 改动文件 | 新增：`src/main/store/settings.ts`、`src/renderer/src/SettingsDialog.tsx`、`tests/unit/settings-store.test.ts`、`tests/e2e/settings.spec.ts`、`README.md`；修改：`src/shared/ipc.ts`、`src/main/index.ts`、`src/main/ipc.ts`、`src/main/ssh/sessions.ts`、`src/main/ssh/sftp.ts`、`src/preload/index.ts`、`src/renderer/src/{api.ts,App.tsx,FilePanel.tsx,styles.css,terminal/TerminalView.tsx,terminal/xterm.ts,hints/controller.ts}`、`tests/unit/hints-controller.test.ts`、`tests/unit/history-store.test.ts`、`openspec/.../tasks.md` |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`pnpm test`（27 files / 265 tests）、`pnpm test:e2e`（9 specs，其中 `settings.spec.ts` 为本批新增）；未覆盖：6.3 关标签确认的端到端、打包（网络超时）、真实 Linux 上的模板跟随与视觉项 |

## 改了什么

- 新增 `settings.json` 设置存储与设置对话框：输入提示（总开关/接受键/候选上限/暂停与清空历史/用户片段）、终端外观（字体族/字号/行高/光标/主题/回滚上限/粘贴换行）、跟随开关、每主机初始化命令、已知主机入口。
- 设置热生效：已打开的终端立即应用外观与回滚行数，提示开关/接受键/候选上限同步给提示控制器；初始化命令在下次连接生效。
- 终端新增缓冲区搜索（Ctrl+F / 搜索按钮，上一处/下一处）与清屏（只清本地缓冲）。
- 每主机初始化命令（登录脚本）在 shell 打开后执行，设置里提供 OSC 7 钩子模板与一键复制。
- 关标签前查询该会话是否有未完成传输，有则弹确认，确认后取消传输再关闭。
- 远端家目录通过 SFTP `realpath('.')` 取回，注入 `~` 路径候选。
- 新增 `README.md` 使用说明（安装、SSH 导入、提示规则、OSC 7 模板、已知限制）。

## 影响面

- 直接调用方：
  - `src/main/index.ts` 构造 `SettingsStore` 并注入 `registerIpc`（`settings` 依赖）。
  - `src/main/ipc.ts`：`settingsGet/settingsUpdate`、`sessionHasTransfers/sessionCancelTransfers`、`fsHomeDir` handler；`openSession` 读取 `settings.initCommands[hostId]` 传给 `SessionManager.open`。
  - `src/main/ssh/sessions.ts`：`OpenSessionRequest.initCommand` 与 `homeDir(sessionId)`；`src/main/ssh/sftp.ts`：`RemoteFs.home()`（缓存）。
  - `src/renderer/src/App.tsx`：加载/更新设置、把设置传给 `TerminalView` 与 `FilePanel`、关标签确认、家目录缓存、设置对话框入口。
  - `src/renderer/src/terminal/TerminalView.tsx`：`settings` 驱动的 `applySettings` 热生效、Ctrl+F 搜索、清屏、粘贴策略、`snippets` 候选来源。
  - `src/renderer/src/terminal/xterm.ts`：`createTerminal(host, settings)`、`applySettings`、`@xterm/addon-search`。
- 间接影响：`hints/controller.ts` 新增 `setCandidateLimit` 并在进入/重置/挂起时清除 Esc 抑制行（修复「同一行文本再次输入时提示被永久抑制」）。
- 未确认的调用方：无（`grep -rn "TerminalView\|FilePanel" src/` 仅 App 使用；`createTerminal` 仅 TerminalView 使用）。

## 实现核心

1. **设置只有一份真值**：`shared/ipc.ts` 的 `DEFAULT_APP_SETTINGS` 同时给主进程与渲染层兜底；`store/settings.ts` 的 `normalizeSettings` 对每个字段做类型/范围校验，坏文件回落默认值并保留 `.corrupt` 备份（沿用 `JsonStore`）。主进程返回完整设置，渲染层每次 patch 后以返回值覆盖本地状态。
2. **热生效走同一个入口**：`TerminalView` 的 effect 监听 `settings`，调用 `bundle.applySettings` 写 `term.options`（字体/行高/光标/主题/scrollback），再 `fit()` 并把行列变化 `resize` 给远端；提示相关字段调用控制器的 `setEnabled/setAcceptKey/setCandidateLimit`。`__termSize` 只是 e2e 观察点。
3. **登录脚本在会话层执行**：初始化命令不经过渲染层，`SessionManager.open` 在 shell 通道建立后直接 `shell.write(cmd + '\r')`，因此首屏就能看到执行结果；每主机配置存在 `settings.initCommands[hostId]`。
4. **关标签确认基于主进程的传输登记**：`transfers` 从 `Map<transferId, AbortController>` 改为带 `sessionId` 的条目，新增按会话统计/取消；渲染层关标签前 `await api.hasActiveTransfers(sessionId)`，有则弹 `ConfirmDialog`，确认后取消传输再释放会话。
5. **`~` 不再猜**：主进程 `RemoteFs.home()` 用 SFTP `realpath('.')` 取家目录并缓存；渲染层连接后取一次，取不到就不给 `~` 候选（符合「没有可靠信息不猜」）。

## 架构（仅本批落点）

```mermaid
flowchart LR
  SET[SettingsDialog.tsx] --> APP[App.tsx]
  APP --> API[api.ts]
  API --> PRE[preload/index.ts]
  PRE --> IPC[main/ipc.ts]
  IPC --> STORE[store/settings.ts]
  IPC --> SESS[ssh/sessions.ts]
  SESS --> SFTP[ssh/sftp.ts]
  APP --> TV[terminal/TerminalView.tsx]
  APP --> FP[FilePanel.tsx]
  TV --> XT[xterm.ts]
  TV --> HC[hints/controller.ts]
```

## 流程：设置改动到终端重绘

```mermaid
flowchart TB
  C[设置对话框改动] --> P[api.settings.update patch]
  P --> N[normalizeSettings 校验]
  N --> W[写 settings.json 并返回完整设置]
  W --> S[App setSettings]
  S --> T[TerminalView settings effect]
  T --> O[term.options 更新 + fit]
  O --> R[resize 同步远端 + 虚影重算]
  S --> H[hints setEnabled/acceptKey/limit]
```

## 风险与未验证项

- **打包未验证**：`pnpm bundle` 因 electron-builder 下载打包资源超时（600s）失败，`release/` 里仍是上一批产物；干净环境安装与 asar 内容检查待网络可用时补做。
- **6.3 关标签确认没有 e2e**：进程内夹具传输太快，无法稳定停在「传输中」；逻辑只经过类型检查与手工代码路径审阅，需注入慢传输或真实链路验证。
- **`~` 候选端到端未覆盖**：夹具 SFTP 未实现 `realpath`，只验证了「拿不到 homeDir 时不出候选」的降级路径。
- **视觉项未自动化**：主题、光标样式、搜索高亮、字号热生效后的像素对齐都只验证了尺寸/状态，未做视觉断言；刷新率与滚动下的虚影贴合仍待手测。
- **设置项即时持久化**：文本类字段在 blur 时写盘；连续编辑未做防抖，写盘频率可接受但未压测。
- 登录脚本按单行命令实现（自动追加回车）；多行脚本未支持。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm typecheck` | 退出码 0 |
| `pnpm lint` | 退出码 0 |
| `pnpm test` | 27 files / 265 tests passed（新增 settings-store 5 个用例、controller 17 个用例含 Esc 抑制回归） |
| `pnpm test:e2e` | 12 specs passed；`settings.spec.ts` 覆盖：提示开关热生效、字号改变可见列数、片段与初始化命令保存、新标签连接后 `init-marker` 出现、Ctrl+F 搜索与清屏、已知主机入口、重启后字号/片段保留；补充：`transfer-close.spec.ts` 覆盖传输中关标签确认、`terminal.spec.ts` 覆盖中文/粘贴/Ctrl+C 双义、`hints.spec.ts` 新增滚动时虚影隐藏/恢复 |
| `pnpm bundle` | 首次两次因 electron-builder 联网下载超时失败；改用 npmmirror 镜像后 `pnpm build` 成功产出 NSIS 安装包（见下方「打包与剪贴板」） |

## 验收补充（同日第三批，2026-11-27）

为补齐 1.3 / 5.5 / 6.3 的自动化验收，在既有实现上做了三处小改动：

1. **测试专用慢传输窗口**：`src/main/ipc.ts` 的 `delayForTestTransfer()` 读取 `CMDPOWER_TEST_TRANSFER_DELAY_MS`，在 `fsDownload` 登记传输后、真正开始前等待；仅 e2e 设置该环境变量，不影响正常运行。`tests/e2e/transfer-close.spec.ts` 用它验证「传输中关标签 → 确认框 → 取消保留标签 → 传输完成 → 再关不再确认」，6.3 由此从「实现完成、未验证」变为已勾选。
2. **终端基础能力 e2e**：`tests/e2e/terminal.spec.ts` 验证中文经 MessagePort/UTF-8 完整显示、Ctrl+V 粘贴、Ctrl+C 的两种语义（选中时复制且远端中断计数为 0；无选中时远端收到中断）。夹具 `TestServerStats` 新增 `interrupts` 计数。中文输入法（IME）仍无法自动化，1.3 保持未勾选。
3. **虚影滚动定位修复**：新增 e2e 用例「滚动到历史后虚影隐藏、滚回底部恢复」时发现 `ghost-overlay` 的行号公式少了滚动偏移：屏幕行应为 `cursorY + baseY - viewportY`，此前只减 `viewportY`，滚动后会留在错误位置。已修正并补了用例，5.5 的滚动路径由此被自动化覆盖（缩放/字号/中文折行仍待手测）。

另外补齐了 `README.md`（原 7.4 的实现部分）与 `docs/acceptance-checklist.md`（原 7.3 的验收清单，16 条人工条目）。

### 打包与剪贴板（同日第四批）

- **打包打通**：设置 `ELECTRON_MIRROR`、`ELECTRON_BUILDER_BINARIES_MIRROR` 指向 npmmirror 后 `pnpm build` 成功，产出 `release/cmdpower Setup 0.1.0.exe`；`app.asar` 989 个条目中 devDependencies 为 0，只含 `out/`、`package.json` 与生产依赖（ssh2/zod 及其传递依赖）。静默安装（`/S /D=...`）退出码 0、创建开始菜单快捷方式；`tests/e2e/packaged.spec.ts` 验证 win-unpacked 与静默安装后的 exe 都以 packaged 模式启动；静默卸载退出码 0 且安装目录、快捷方式被清除。用户数据目录未做标记验证（真实 `%APPDATA%/cmdpower` 已存在，避免动用户数据），卸载保留数据仍按设计说明与验收清单人工复核。
- **剪贴板改走主进程桥**：原先 Ctrl+C/Ctrl+V 用渲染层 `navigator.clipboard`，在自动化/无交互桌面环境下不可靠；新增 `clipboard:read` / `clipboard:write` IPC，`TerminalView` 与设置里的「复制模板」统一走 `api.clipboard`。e2e 中系统剪贴板可用时断言粘贴与复制内容，不可用时跳过这部分并保留 Ctrl+C 中断语义断言（中断计数由夹具统计）。
- `tests/e2e/packaged.spec.ts` 在 `release/win-unpacked` 不存在时自动跳过，避免干净检出时 `pnpm test:e2e` 失败。

### 真实 Linux 验收（同日第五批）

本机原先没有 Docker/WSL；改用一台已有 SSH 访问的 CentOS Stream 9（bash 5.1、vim 8.2、htop 3.3、`C.utf8`）作为真实目标，在 `/tmp/cmdpower-accept` 下预置 `big-5000`、`big-20000`、`note.txt` 与 `link-loop` 软链。新 spec `tests/e2e/real-target.spec.ts` 通过 `CMDPOWER_REAL_HOST/PORT/USER/PASSWORD` 启用（未设置时跳过，密码只从环境变量读取且该 spec 关闭 trace，避免凭据落到报告里）：

- 中文 `printf '中文验收\n'` 在真实 shell 回显正确；vim 打开进入 alternate buffer、`hello cmdpower` 可见、`:q!` 回到 normal；htop 进入 alternate、`q` 退出。
- 窗口 `setSize(1000,700)` 后 `__termSize` 变化，并用远端 `stty size` 的输出交叉验证 PTY 尺寸同步。
- 设置里给该主机填入 OSC 7 模板 → 新建标签（登录脚本执行）→ `cd /tmp/cmdpower-accept` 后文件面板显示「跟随 …」并展开，证明 4.2 的初始化命令在真实 shell 上可用。
- `cd /tmp/cmdpower-accept/big-20000` 后文件面板可列出并滚动（20000 项），终端随后仍能执行命令；`link-loop` 标注为 ↳ 且不展开。
- 高频输出：2MB `yes` 在 DOM 渲染器下 27s 完成；单独用例跑 10MB 用时 125.7s，期间输入的 `after-10mb` 在输出结束后执行、随后 `still-alive` 可响应——说明不丢字节、连接不断，但 DOM 渲染器吞吐是自动化环境瓶颈（产品默认走 WebGL，实际更宽松）。
- 顺带修了一个 e2e 才暴露的问题：`__termSize` 原先只在设置变更时更新，窗口 resize 后读不到新尺寸；已改为在 `ResizeObserver` 完成 fit 后同步更新（仅调试/测试观察点，不改变产品行为）。

以上使 tasks 2.2、2.6 从「未验证」变为已勾选；7.3 清单中 vim/htop/大目录/OSC 7 模板/符号链接等条目回填为通过。后续又给目标机装上 tmux 3.2a，并在同一 spec 增加第三组用例（20s 通过）：连续 15 次方向键后提示静默、Ctrl+C 与后续命令正常；tmux 进入 alternate、`Ctrl+b "` 分屏执行命令、`Ctrl+b d` detach 回 normal、`tmux ls` 仍能看到会话并 kill；标签一跑 2MB 输出期间标签二仍能执行命令并回显。7.3 清单里 tmux 与双标签并行回填通过、连续方向键回填「部分通过（物理长按未测）」；剩余中文输入法、物理长按、断网重连、虚影视觉贴合仍需人工执行。
