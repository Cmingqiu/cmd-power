# cmdpower

Windows 桌面 SSH 终端工作台：SSH 终端 + 右侧远程文件面板 + 输入提示（ghost text / Tab 补全）。Electron + React + TypeScript，无原生模块。

## 安装与启动

**方式一：安装包**

- 产物在 `release/cmdpower Setup 0.1.0.exe`（由 `pnpm build` 生成，未签名）。
- 首次运行 Windows 会弹 SmartScreen：点「更多信息」→「仍要运行」。
- 安装/卸载不会删除数据目录。

**方式二：源码运行**

```bash
pnpm install
pnpm dev            # 开发态，改代码即时热更新
```

首次 `pnpm install` 需要下载 Electron 运行时；国内网络建议设置 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`（本机已按此安装过）。

## 连接主机

1. 点右上角「主机」。
2. 已在本机 `~/.ssh/config` 配置过的主机会自动列出，标记「来自 ~/.ssh/config」，只能改显示名；也可以在对话框里新建主机（地址/端口/用户/密码或私钥）。
3. 点主机即建立连接。首次连接会弹出服务器指纹，核对后点「信任并继续」，记录写入 `known_hosts`。
4. 之后重连若服务器公钥变化，会以 `E_HOSTKEY_MISMATCH` 阻断并提示中间人风险；需要先到「已知主机」里删除旧记录，再重新确认指纹。

凭据经 Windows DPAPI（`safeStorage`）加密后保存在数据目录，界面与日志里没有明文。

## 终端与多标签

- 「+」新建标签，每个标签独立会话与滚动位置；同一主机只建立一条 SSH 连接。
- 双击标签可重命名，`×` 关闭标签；标签还有未完成的上传/下载时会先确认。
- 断线后标签保留历史输出，点「重连」补凭据即可恢复。
- Ctrl+C：有选中文本时复制，无选中时发中断；Ctrl+V 粘贴。
- 「搜索 / 清屏」按钮在终端右上角，搜索用 Ctrl+F；清屏只清本地缓冲，不影响远端会话。

## 输入提示与补全

提示来自三类来源：本机命令历史（全局、带来源主机）、当前主机浏览过的路径、设置里的用户片段。

- 唯一候选时，光标后显示灰色虚影；按 **Tab** 接受（接受键可改为右方向键或 Ctrl+Space，也可关闭接受）。
- 多候选、或光标不在行尾、空行时，Tab 原样发给远端，shell 自带补全照常工作。
- 候选可见时 Esc 取消且不发字节；Enter 只发回车，不会隐式接受候选。
- 路径候选只在参数位、且以 `/`、`~`、`./`、`../` 开头时出现；目录补 `/`，含空格或 shell 元字符时自动加引号（可直接回车执行）。
- **隐私**：只有每个字符都被远端回显过的整行才记入历史；密码、`sudo -S`、`mysql -p` 等不回显输入不记录；空格开头的命令不记录。设置里可暂停、清空全部、按主机清空。

## 文件面板与目录跟随

- 右侧面板懒加载目录、虚拟滚动，支持上传/下载（进度可取消）、新建/重命名/删除、拖拽上传、隐藏文件开关。
- 面板只跟随**当前活动标签**的目录；同一主机多标签共享面板状态，切换主机后再切回会恢复原路径与展开状态。
- 跟随依赖远端 shell 上报 OSC 7。bash 默认不发，可在「设置 → 每主机初始化命令」里点「填入 OSC 7 钩子模板」并保存，**下次连接生效**：

  ```bash
  PROMPT_COMMAND='printf "\033]7;file://%s%s\033\\" "$HOSTNAME" "$PWD"'
  ```

  没配置时面板显示「跟随不可用」，不会轮询或猜目录。
- 断线时面板提示断开并丢弃过期读取，重连后按断开前的展开链恢复。

## 设置

右上角「设置」，全部保存在 `%APPDATA%/cmdpower/settings.json`：

- 输入提示：总开关、接受键、候选上限、暂停历史、清空全部/按主机清空历史、用户片段（每行一条）。
- 终端外观：字体族、字号、行高、光标样式、深/浅主题、回滚行数上限、粘贴换行策略（保留/去除末尾换行）——热生效。
- 跟随开关（文件面板是否跟随终端目录）。
- 每主机初始化命令（下次连接生效，等价 XShell 登录脚本）。
- 已知主机管理入口（查看指纹、二次确认删除）。

## 数据与卸载

- 数据目录：`%APPDATA%\cmdpower`（`hosts.json`、`secrets.json` 密文、`known_hosts`、`history.jsonl`、`settings.json`、`config-aliases.json`）。
- 卸载保留数据；想彻底清空直接删除该目录（会丢失已保存凭据与历史）。

## 已知限制

- 首版只在 Windows 11 上验证；Linux/macOS 未做构建验收。
- 安装包未签名，会有 SmartScreen 提示。
- 提示依赖「每个字符都被回显」这一信号：复杂提示符、远端自己改写输入行、极快节奏下会降级为「不提示」，不会给出错误补全。
- OSC 7 跟随需要用户自己配置远端钩子；不自动改远端 `~/.bashrc`。
- 暂不支持本地 shell 标签、会话录制、多窗口。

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

错误码一览（界面文案由错误码决定）：`E_UNREACHABLE` 不可达、`E_PORT_REFUSED` 端口无服务、`E_AUTH_REJECTED` 认证失败、`E_KEY_UNREADABLE` 私钥不可读、`E_KEY_PASSPHRASE` 私钥口令错误、`E_METHOD_REJECTED` 认证方式被拒绝、`E_HOSTKEY_MISMATCH` 主机公钥变化（已阻断）、`E_UNKNOWN` 未知。
