# cmdpower

Windows 桌面 SSH 终端工作台：SSH 终端 + 右侧远程文件面板 + 输入提示（ghost text / Tab 补全）；不连服务器时也能当本地终端用。Electron + React + TypeScript，唯一原生依赖是本地终端用的 node-pty（预编译，不需要编译工具链）。

## 安装与启动

**方式一：安装包**

- 产物在 `release/cmdpower Setup 0.2.0.exe`（由 `pnpm build` 生成，未签名）。
- 首次运行 Windows 会弹 SmartScreen：点「更多信息」→「仍要运行」。
- 安装/卸载不会删除数据目录。

**方式二：源码运行**

```bash
pnpm install
pnpm dev            # 开发态，改代码即时热更新
```

首次 `pnpm install` 需要下载 Electron 运行时；国内网络建议设置 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`（node node_modules/electron/install.js）。本地终端依赖 `node-pty`：npm tarball 自带 win32 预编译（N-API），安装期不编译、不需要 VS Build Tools；`pnpm-workspace.yaml` 里显式 `allowBuilds: node-pty: false`，安装脚本不跑属预期。

## 连接主机

1. 点会话栏底部的「主机」。
2. 已在本机 `~/.ssh/config` 配置过的主机会自动列出，标记「来自 ~/.ssh/config」，只能改显示名；也可以在对话框里新建主机（地址/端口/用户/密码或私钥）。
3. 点主机即建立连接。首次连接会弹出服务器指纹，核对后点「信任并继续」，记录写入 `known_hosts`。
4. 之后重连若服务器公钥变化，会以 `E_HOSTKEY_MISMATCH` 阻断并提示中间人风险；需要先到「已知主机」里删除旧记录，再重新确认指纹。

凭据经 Windows DPAPI（`safeStorage`）加密后保存在数据目录，界面与日志里没有明文。

## 会话栏与终端

- 左侧会话栏：顶部品牌与「新建会话」按钮打开主机对话框（选已存主机或本地终端），下面按分组排列会话，每行有状态点、名称与连接目标；放不下时纵向滚动。
- 会话栏可收起：用会话栏底部的折叠按钮或 Ctrl+Shift+B（Ctrl+B 留给 tmux），收起后终端占满工作区；收起状态记在 `settings.json` 里，重启保留。
- 每个会话独立 PTY 与滚动位置；同一主机只建立一条 SSH 连接。
- **本地终端**：启动时若没有任何会话，会自动开一个本地会话（不连 SSH，直接跑本机 shell，默认自动探测 `pwsh → powershell → cmd`）。也可以点「主机」→「本地终端」再开一个。本地会话的颜色、行编辑、补全、Ctrl+C、窗口 resize、vim/less 等全屏程序与 SSH 会话一致；文件面板显示本机目录，不显示远端目录，也不跟随目录。
- 双击会话可重命名，`×` 关闭；还有未完成的上传/下载时会先确认。
- 断线后会话保留历史输出，点「重连」补凭据即可恢复；本地会话退出后点「重开」重新起 shell，输出保留。
- Ctrl+C：有选中文本时复制，无选中时发中断；Ctrl+V 粘贴。
- 「搜索 / 清屏」按钮在终端右上角，搜索用 Ctrl+F；清屏只清本地缓冲，不影响远端会话。
- **会话跨重启恢复**：重启后原样带回会话清单——SSH / 本地标签、主机、自定义标题、分组、顺序和当前页。只自动重连上次的当前页：手动主机有已存凭据、或来自 `~/.ssh/config` 的私钥主机可用已存认证；没有可免交互取得的凭据时停在「已断开」，启动时不弹凭据框；其余 SSH 标签点「重连」才连。本地标签恢复成新开的 shell；不恢复上次的终端输出、cwd 与文件面板状态。上次把会话全关了就退出，下次保持空工作区；只有首次启动（还没有会话快照）才照旧自动开一个本地终端。主机已从主机清单消失的标签保留并写明原因，只能关闭。

## 输入提示与补全

提示来自三类来源：本机命令历史（全局、带来源主机）、当前主机浏览过的路径、设置里的用户片段。

- 唯一候选时，光标后显示灰色虚影；按 **Tab** 接受（接受键可改为右方向键或 Ctrl+Space，也可关闭接受）。
- 多候选时在输入行上方展开候选浮层（输入行在首行、上方放不下时翻到下方），显示候选来源并高亮命中片段；**↑/↓** 移动高亮、**Tab** 接受高亮项、**Esc** 关闭、鼠标点击接受。浮层展开时虚影隐藏；Enter 始终原样回车，不接受候选。**本地与 SSH 共用同一浮层及键位**：浮层展开时方向键与接受键由候选占用；按 Esc 关闭当前行提示后，方向键与 Tab 才重新交给远端 shell。SSH 在已确认的行上继续键入、退格/Delete 时立即按本地预测更新，不等远端回显；回显不符或超时则隐藏。移动光标、翻看历史、行编辑快捷键或远端 Tab 补全改写输入行后，SSH 会从终端当前行重新确认输入；光标在行中间时先隐藏，回到行尾自动恢复。新行首次非空回显确认前、提示符/输入行边界无法确认、shell 在行内插入本地预测（如 PowerShell PSReadLine）时仍静默降级为不提示。
- 接受键关闭（只提示不补全）时，浮层仍可浏览与点击接受，但 Tab 和配置的接受键都透传给 shell；关闭输入提示总开关后浮层与虚影都不出现。
- 光标不在行尾、空行、已用 Esc 关闭当前行提示或没有本地接受目标时，Tab 原样发给远端，shell 自带补全照常工作。
- 候选可见时 Esc 取消且不发字节；Enter 只发回车，不会隐式接受候选。
- 路径候选只在参数位、且以 `/`、`~`、`./`、`../` 开头时出现；目录补 `/`，含空格或 shell 元字符时自动加引号（可直接回车执行）。
- **隐私**：只有每个字符都被远端回显过的整行才记入历史；密码、`sudo -S`、`mysql -p` 等不回显输入不记录；空格开头的命令不记录。设置里可暂停、清空全部、按主机清空。

## 状态栏

窗口底部状态栏只显示网络延迟、CPU 与内存三项，右对齐，取不到时显示 `—` 且不弹错误：

- **Network**：只在当前活动 SSH 会话上做一次轻量命令往返计时；本地会话/无会话显示 `—`，不向外探测。
- **CPU / Memory**：当前主机整机口径，每 2 秒刷新；内存显示为「已用 / 总量 GB」。活动页签是已连接的 SSH 会话时取所连 **Linux 服务器**的 `/proc/stat` 与 `/proc/meminfo`（`MemTotal − MemAvailable`，复用该会话的连接）；本地会话/无会话取本机。切到 SSH 先显示 `—` 等首份远端读数，SSH 连接中/断开/失败、非 Linux 或读不到 `/proc` 也显示 `—` 并继续重试，不回退本机值；切回本地立即恢复本机值。同一主机的多个 SSH 页签之间切换保持 CPU/内存连续。悬停 CPU 或内存数值可看到归属（如「来自 192.168.1.5 的整机指标」）。
- **阈值着色**：网络 <50ms 正常、50–150ms 警告、>150ms 异常；CPU <70% / 70–90% / >90%；内存 <75% / 75–90% / >90%。正常为低饱和青绿，警告为琥珀，异常为珊瑚红。

## 文件面板与目录跟随

- 右侧面板懒加载目录、虚拟滚动，支持上传文件、下载（进度可取消）、新建/重命名/删除、拖拽上传、隐藏文件开关。目录树支持多选：`Ctrl+单击` 切换选中，`Shift+单击` 按锚点连选，普通单击回到单选；选中多于 1 项时可右键批量删除（确认框逐条列出完整路径，按树序处理，某个目标失败不阻塞其余目标并逐条说明失败路径；结束后仅保留失败且仍存在的目标为选中）。本地与 SSH 都能永久递归删除非空目录（含隐藏项与空子目录）；确认框会说明目标路径与全部内容，符号链接和 Windows 目录联接只删链接本身、不跟随目标。删除期间显示「正在删除…」（批量显示 i/N）并禁用该面板的新建、重命名、删除、上传和拖入；单个目标内部失败即停并标出实际失败路径，已删部分不恢复，不提供取消或撤销。
- 上传文件夹：右键菜单与底部「上传」菜单都可选「上传文件…」或「上传文件夹…」，也支持从资源管理器拖入文件或文件夹（可混拖）。文件夹会保留所选文件夹自身、内部层级、隐藏文件与空目录；符号链接、junction 与特殊文件不跟随并在面板提示跳过项。与远端同名时沿用三选一：覆盖会递归合并同名目录（覆盖同名文件、保留远端独有文件），跳过整个顶层项，重命名为唯一顶层名；类型不同（文件 ↔ 目录、链接/特殊项）不允许覆盖，合并中遇到较深的同名冲突则跳过并提示。上传失败或取消立即停止，已传部分不回滚。
- 面板宽度可拖动：拖面板左边缘的分隔条改宽度（220px ~ min(工作区宽一半, 480px)），双击复位 292px，方向键每次微调 16px；宽度记在 `settings.json` 里，重启保留。切到本地会话时面板改为显示本机目录，宽度与折叠状态保持。
- 「刷新」重读根目录和所有已展开的目录：保留展开状态与选中项，列表不闪空，新增内容直接出现。
- 面板只跟随**当前活动会话**的目录；同一主机多会话共享面板状态，切换主机后再切回会恢复原路径与展开状态。
- 跟随依赖远端 shell 上报 OSC 7。bash 默认不发，可在「设置 → 每主机初始化命令」里点「填入 OSC 7 钩子模板」并保存，**下次连接生效**：

  ```bash
  PROMPT_COMMAND='printf "\033]7;file://%s%s\033\\" "$HOSTNAME" "$PWD"'
  ```

  没配置时面板显示「跟随不可用」，不会轮询或猜目录。

- 断线时面板提示断开并丢弃过期读取，重连后按断开前的展开链恢复。

## 设置

会话栏底部的「设置」，全部保存在 `%APPDATA%/cmdpower/settings.json`：

- 输入提示：总开关、接受键、候选上限、暂停历史、清空全部/按主机清空历史、用户片段（每行一条）。
- 外观：字体族、字号、行高、光标样式、应用主题（深色/浅色，同时作用于工作台与终端，默认深色）、回滚行数上限、粘贴换行策略（保留/去除末尾换行）、显示终端水印、尺寸大小——热生效；应用主题沿用原有 `theme` 字段保存，重启时首帧与窗口底色直接使用已保存主题。
- 本地终端：本地 shell 路径与参数（留空自动探测 `pwsh → powershell → cmd`；填 Git Bash、WSL、cmd 等可覆盖，参数空格分隔、支持双引号包裹）——新开本地会话生效。
- 文件面板跟随开关（文件面板是否跟随终端目录）。
- 每主机初始化命令（下次连接生效，等价 XShell 登录脚本）。
- 已知主机管理入口（查看指纹、二次确认删除）。

## 数据与卸载

- 数据目录：`%APPDATA%\cmdpower`（`hosts.json`、`secrets.json` 密文、`known_hosts`、`history.jsonl`、`settings.json`、`sessions.json`、`config-aliases.json`）。
- 卸载保留数据；想彻底清空直接删除该目录（会丢失已保存凭据与历史）。

## 已知限制

- 首版只在 Windows 11 上验证；Linux/macOS 未做构建验收。本地终端依赖 ConPTY，要求 Windows 10 1809+。
- 安装包未签名，会有 SmartScreen 提示。
- 提示依赖回显确认与可校验的当前行边界：新行确认前、回显被关闭、提示符前缀变化、宽字符/折行无法精确对应时仍降级为「不提示」，不会给出错误补全。SSH 经光标/行编辑或远端补全后从屏幕恢复的行只用于显示，不直接写入历史。本地 PowerShell 7 的 PSReadLine 行内预测会在输入行里写入建议文本，因此默认不出虚影/浮层；本地 `cmd.exe` 可正常提示，终端自动焦点报告不会打断提示。
- OSC 7 跟随需要用户自己配置远端钩子；不自动改远端 `~/.bashrc`。本地终端不跟随目录（PowerShell/cmd 默认不上报目录）。
- 本地终端显示本机文件面板，不显示远端目录；目录跟随只在远端 shell 上报 OSC 7 时可用。
- 暂不支持会话录制、多窗口。
- 异常强杀后，Electron 的凭据加密密钥可能还没来得及落盘，已保存的密码可能解不开：当前页会静默退回「已断开」，点「重连」重新输入一次即可。

## 开发

```bash
pnpm typecheck      # tsc --noEmit
pnpm lint           # eslint 9 flat config
pnpm test           # vitest：单测 + 进程内 ssh2.Server 集成测试
pnpm test:e2e       # electron-vite build + playwright electron（release/ 存在时额外跑打包产物冒烟）
pnpm build          # typecheck + build + electron-builder --win nsis
```

打包时 electron-builder 需要下载 Electron 与 NSIS 资源；国内网络可按如下方式构建：

```bash
# Git Bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ \
ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/ \
pnpm build
```

错误码一览（界面文案由错误码决定，主进程不向渲染层传中文原始文本）：`E_UNREACHABLE` 不可达、`E_PORT_REFUSED` 端口无服务、`E_AUTH_REJECTED` 认证失败、`E_KEY_UNREADABLE` 私钥不可读、`E_KEY_PASSPHRASE` 私钥口令错误、`E_METHOD_REJECTED` 认证方式被拒绝、`E_HOSTKEY_MISMATCH` 主机公钥变化（已阻断）、`E_LOCAL_SHELL` 本地终端启动失败、`E_UNKNOWN` 未知。客户端更新失败状态（`updates:state` 的 `error` 分支）只上报 `code`：`E_UPDATE_NETWORK` 网络不可达、`E_UPDATE_NOT_FOUND` 更新源未找到（404）、`E_UPDATE_FORBIDDEN` 更新源拒绝访问（403）、`E_UPDATE_RATE_LIMITED` 请求过于频繁、`E_UPDATE_UNKNOWN` 其他未知失败；中文文案由渲染层 `src/renderer/src/error-text.ts` 的 `updateErrorText` 统一映射。

## 发布

发布走 [`.github/workflows/release.yml`](.github/workflows/release.yml)：推送 `v*` tag 或在 Actions 里手动触发 `Release`，在 `windows-latest` 上用 Node 24 + pnpm 执行 typecheck/lint/test，再由 `pnpm release` 构建 Windows x64 NSIS 安装包并上传到 GitHub Releases `Cmingqiu/cmd-power`（正式 release，非 draft/prerelease）。令牌只用工作流自带的 `GITHUB_TOKEN`（`contents: write`），不需要也不要在仓库里配置其他凭据。

1. 把 `package.json` 的 `version` 改为新版本（如 `0.2.0`）并提交。
2. 打同版本 tag 并推送：`git tag v0.2.0`、`git push origin v0.2.0`。tag 不是 `v` + `package.json` 版本时工作流直接失败，不会发布。
3. 也可以在 Actions 里手动运行 `Release`：在分支上按 `package.json` 当前版本构建并发布；手动选择 tag 运行时同样校验 tag。

`pnpm build` 仍是本地打包（`--publish never`，只生成 `release/`，不上传）；`pnpm release` 会构建并发布，供 CI 使用。

这是无签名的内部更新通道：Windows 可能提示未知发布者或拦截安装，不能把它当作可信的对外分发渠道。
