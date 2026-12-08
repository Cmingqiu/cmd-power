# 文件面板可拖宽、刷新整树重读、本地终端标签

| 项 | 值 |
|---|---|
| 日期 | 2026-12-08 |
| 规模 | N（新增本地终端能力、引入唯一原生依赖 `node-pty`，跨主进程/预加载/渲染层/打包/文档） |
| 改动文件 | 新增：`src/main/local/shell.ts`、`src/renderer/src/file-panel-width.ts`、`tests/unit/local-shell.test.ts`、`tests/integration/local-session.test.ts`、`tests/unit/file-panel-width.test.ts`、`tests/e2e/{panel-resize,panel-refresh,local-terminal}.spec.ts`、`docs/changes/2026-12-08-local-shell-and-panel.md`；修改：`src/main/{ipc.ts,ssh/sessions.ts,store/settings.ts}`、`src/shared/ipc.ts`、`src/preload/index.ts`、`src/renderer/src/{App.tsx,tabs.ts,FilePanel.tsx,SettingsDialog.tsx,dialogs.tsx,styles.css,api.ts,error-text.ts,terminal/TerminalView.tsx,TabBar.tsx}`、`package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`tests/e2e/*`（9 个既有 spec 同步基线 + `packaged.spec.ts` 扩展）、`README.md`、`openspec/changes/cmdpower-mvp/{design.md,proposal.md}`、`docs/acceptance-checklist.md`、`.gitignore` |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`npx vitest run`（30 files / 297 tests）、`npx playwright test`（21 passed / 4 skipped，含打包冒烟 1 passed / 1 skipped）、`pnpm bundle`（exit 0）；未覆盖：本地标签里的 vim/htop 全屏程序、真实 Linux 目标用例（需要 `CMDPOWER_REAL_*` 与 Docker/WSL 目标，跳过） |

## 改了什么

1. **文件面板宽度可拖动**：面板左边缘出现 5px 分隔条，拖动实时改宽（220px ~ 窗口 60%），松手写入 `settings.json` 的 `filePanelWidth`，重启保留；双击复位 300，方向键每次 ±16，`role="separator"` 可聚焦。
2. **刷新改为整树重读**：重读根目录与所有已展开目录，保留展开态与选中、不闪空，失败只把该节点置错误态；与「重连后恢复展开链」共用同一实现。
3. **工具栏按钮不再把词折行**：`flex-wrap: wrap` + `flex: none` + `white-space: nowrap`，默认 300px 下六个按钮一行，拖窄时整行换行。
4. **本地终端**：启动无标签时自动开本地标签，主机对话框也可再开；跑真 PTY（`node-pty` 预编译），颜色/PSReadLine/vim/Ctrl+C/resize 与 SSH 标签一致；输入提示与命令历史照常（伪主机 id `local`）。本地标签不显示文件面板，切回 SSH 标签时面板展开态与暂停跟随不丢。设置里可指定 shell 路径与参数，留空自动探测 `pwsh → powershell → cmd`。

## 影响面

- 直接调用方：`src/renderer/src/App.tsx:465`（`hasFilePanel`）与 `:467`（`showFilePanel`）决定面板挂载/显示；`App.tsx` 的 `attempt` 按 `tab.kind` 分支调用 `api.openSession` / `api.openLocalSession`（`src/renderer/src/api.ts:41`）。
- 主进程：`src/main/ipc.ts:296` 的 `openLocalSession` 先交 MessagePort 再 `sessions.openLocal`（`src/main/ssh/sessions.ts:163`），后者调 `src/main/local/shell.ts:126` 的 `openLocalShell`；SSH 与本地会话共用 `sessions.ts` 的 `conclude`（原 `finish` 内联逻辑抽出）。
- 既有 SSH 路径：`sessions.ts` 的 `open()` 保留原语义（pool lease/SFTP/OSC 7 仅 SSH 有），`remoteFs()` 对本地会话返回 `E_SFTP_UNSUPPORTED`，`homeDir()` 对本地会话返回 `os.homedir()`。
- 测试基线：启动自动多一个本地标签，使既有 9 个 e2e spec 的标签计数、端口索引、活动终端选择器需要同步（`tests/e2e/*`）；`__termPorts` 索引 0 现在是本地标签。
- 间接影响：`src/renderer/src/styles.css` 的标签栏改为 `flex: none` + 固定 32px 高 + 6px 横向滚动条，避免 9+ 标签时关闭按钮被相邻标签遮挡、以及滚动条出现导致 PTY 行数变化。
- 未确认的调用方：全仓 grep `xterm-rows`，无后缀的定位已改为 `.terminal-layer--active .xterm-rows`；`fix` 前已逐处核对（`tests/e2e/connect.spec.ts:80`、`:90`）。

## 实现核心

1. **「无原生模块」的唯一例外，用预编译规避构建链**：Windows 真 PTY 只有 ConPTY（Win32 API），纯 JS 管道拿不到回显/行编辑/全屏程序。`node-pty` 1.1.0 的 npm tarball 自带 `prebuilds/win32-x64`（N-API，不绑 Electron ABI），安装期不编译、`npmRebuild:false` 不变；`pnpm-workspace.yaml` 显式 `allowBuilds: node-pty: false` 让 `pnpm install` 不再因「被忽略的构建脚本」退出 1；打包靠 `asarUnpack: ["**/*.node", "**/node_modules/node-pty/**"]`（`package.json`），由 `packaged.spec.ts` 实测。
2. **本地会话复用 SSH 的终端协议，而不是另造一套**：`SessionManager` 里 SSH 与 local 两条路径共用端口协议、`sessionId` 与收尾顺序 `conclude`；差异只在「没有 pool lease / SFTP / OSC 7」。这样 `TerminalView`、resize 上报、关标签与退出清理全部不用分叉。
3. **面板「挂载」与「显示」拆开**：`hasFilePanel = hostIds.length > 0` 决定常挂载（沿用逐主机 `display:none` 保状态），`showFilePanel = active?.kind === 'ssh'` 决定显示；不显示时 `.workspace` 退回单列、分隔条条件渲染。这样切本地再切回 SSH，展开链与「已暂停跟随」还在（spec 用户故事 18）。
4. **读目录只有一套实现**：`FilePanel.tsx:103` 的 `reloadTree(targets)` 同时服务「连接/重连后恢复已展开链」和工具栏「刷新」；刷新不 `setDirs({})`、不重置 `expanded`，失败只置该节点错误，最后用返回的 `present` 集合校准选中。
5. **宽度真值只有一个**：`filePanelWidth` 存设置（主进程 `normalizeSettings` 夹到 220~1200），渲染层 `clampFilePanelWidth` 再按视口夹到 `min(60vw, 1200)`；拖动过程只改本地 state（rAF 节流），`pointerup`/键盘/双击才写盘。

## 架构（仅本批落点）

```mermaid
flowchart LR
  subgraph renderer
    App["App.tsx<br/>三列布局 / 本地标签 / 面板挂载-显示"]
    FilePanel["FilePanel.tsx<br/>reloadTree 刷新"]
    FPW["file-panel-width.ts<br/>clampFilePanelWidth"]
    Tabs["tabs.ts<br/>kind + LOCAL_HOST + addLocalTab"]
    SettingsDlg["SettingsDialog.tsx<br/>本地终端设置"]
  end

  subgraph preload-bridge["preload/index.ts"]
    Bridge["openLocalSession 桥"]
  end

  subgraph main
    Ipc["ipc.ts<br/>session:openLocal"]
    Sessions["ssh/sessions.ts<br/>openLocal + conclude"]
    Shell["local/shell.ts<br/>openLocalShell"]
    SettingsStore["store/settings.ts<br/>normalize 新字段"]
  end

  Pty["node-pty 预编译<br/>(ConPTY, 未改)"]
  Ssh["ssh/session.ts<br/>[未改] SSH 通道"]
  Xterm["terminal/TerminalView.tsx<br/>[未改] xterm 渲染"]

  App --> FilePanel
  App --> FPW
  App --> Tabs
  SettingsDlg -->|settings:update 未改| SettingsStore
  App -->|openLocalSession| Bridge
  Bridge --> Ipc
  Ipc --> Sessions
  Sessions --> Shell
  Shell --> Pty
  Sessions --> Ssh
  Sessions -->|MessagePort 未改| Xterm
  Ipc -->|MessagePort 交端口 未改| Xterm
```

## 流程：本地标签从入口到输出

```mermaid
sequenceDiagram
  participant App as App.tsx
  participant Tabs as tabs.ts
  participant Api as api.ts / preload
  participant Ipc as main/ipc.ts
  participant SM as SessionManager
  participant LS as local/shell.ts
  participant Pty as node-pty
  participant Term as TerminalView

  App->>Tabs: 启动无标签 → addLocalTab()
  App->>Api: attempt(kind=local) → openLocalSession(cols,rows)
  Api->>Ipc: invoke session:openLocal
  Ipc->>Ipc: MessageChannelMain + 先 postMessage 端口
  Ipc->>SM: openLocal({sink, cols, rows, localShell…})
  SM->>LS: openLocalShell()
  LS->>Pty: spawn(pwsh/powershell/cmd 或用户配置)
  Pty-->>LS: onData
  LS-->>SM: onOutput(Buffer)
  SM-->>Term: {t:'output'} 经 MessagePort
  Term-->>App: 输入 → port {t:'input'} → PTY
  App->>App: 状态栏显示 shellName，面板整块隐藏
```

## 风险与未验证项

- **本地全屏程序未做自动化**：vim/htop/less 在本地标签里的表现只在理论层（真 PTY）成立，未跑 e2e；验收清单第 20 条留人工。SSH 侧的全屏程序由既有 real-target 用例覆盖（本次未改）。
- **真实 Linux 目标用例被跳过**：3 条 `real-target.spec.ts` 需要 `CMDPOWER_REAL_*` 与 Docker/WSL 目标，本次环境未执行；它们只被本次改了标签计数（2→3），未改断言意图。
- **NSIS 安装包未重打**：`pnpm bundle`（`electron-builder --dir`）验证了 `win-unpacked` + asarUnpack 后 node-pty 可加载；`cmdpower Setup 0.1.0.exe` 未重新生成与安装验证。
- **`pnpm dev` 从终端启动时**，结束本地 shell 可能打印 node-pty 的 `AttachConsole failed` 堆栈（功能不受影响，打包后 GUI 启动无此噪音）——已写入 README 与验收清单。
- **打包体积**：`node-pty` 安装 61MB、其中 ~28MB 是 `.pdb`；`files` 排除了 pdb 与 `darwin-*` 预编译，但 `win32-arm64` 预编译仍在包里（本轮未再压缩，属可选优化）。
- **面板宽度上限依赖视口**：主进程只校验 220~1200，60vw 的夹取发生在渲染层；若窗口被缩到很小，宽度会被动态压小但不回写设置。
- **窗口缩放后的宽度回显**：`viewportWidth` 变化只影响渲染层夹取，未回写 `settings.json`，因此放大窗口后不会自动回到用户拖过的更宽值。
- **标签栏布局修复属连带改动**：`flex: none` + 固定高度 + 自定义滚动条是为了让既有「多标签」用例在 9 个标签下仍能点击与保持 PTY 尺寸一致；该改动在本次 e2e 中被 `tabs.spec.ts` 覆盖，但未做人工视觉检查。两轴审查（Standards / Spec）把它记为超出三原始需求的连带范围，保留的理由：不加 `flex: none` 时 9 个标签会把标签压扁到关闭按钮与相邻标签重叠（既有点击用例会红）；不固定高度则横向滚动条出现会让 PTY 行数从 38 变 37（既有的「新标签尺寸一致」断言会红）。

## 验证证据

两轴审查（Standards / Spec）后的修复已包含在提交 `db4aeb6` 里：设置文本不再落盘 trim、宽度越界改为夹取、刷新选中校准改为「父目录读成功才判定消失」、`SessionRecord` 联合类型去掉不可达分支、抽出 `portEvent`/`attachCommands`/`remember` 收敛重复、补真实进程 kill / 极值宽度 / 窗口缩放 / 宽度恢复的验收。

| 命令 | 结果 |
|---|---|
| `pnpm install --frozen-lockfile`（加 `allowBuilds: node-pty: false` 后） | 退出码 0（修复前 `ERR_PNPM_IGNORED_BUILDS` 退出 1） |
| `pnpm typecheck` | 退出码 0 |
| `pnpm lint` | 退出码 0 |
| `npx vitest run` | 30 files / 297 tests passed（基线 265 + 新增 32，含真实 pty 关进程的集成测） |
| `npx playwright test tests/e2e/panel-resize.spec.ts` | 2 passed（拖动改宽/终端 cols/重启恢复/键盘/双击 + 极值夹取/窗口缩小/最窄换行；清理后连跑稳定） |
| `npx playwright test tests/e2e/panel-refresh.spec.ts` | 旧实现先红（按钮高 38px 折两行；刷新后行数 5→2），改后 1 passed（含选中项消失后清空、外部新增目录可见） |
| `npx playwright test tests/e2e/local-terminal.spec.ts` | 3 passed（启动即有本地标签、命令输出、面板不显示、二开、切 cmd、切回保留展开态与面板宽度、exit→重开） |
| `npx playwright test`（全量，含打包冒烟） | 21 passed / 4 skipped（3 条真实 Linux + 1 条静默安装未配置） |
| `pnpm bundle` + `npx playwright test tests/e2e/packaged.spec.ts` | bundle exit 0；packaged 1 passed / 1 skipped（本地标签在 asarUnpack 后可跑命令） |
| `git log 96b4b7c..HEAD --oneline` | 11 个提交，43 files，+2239/−158 |
