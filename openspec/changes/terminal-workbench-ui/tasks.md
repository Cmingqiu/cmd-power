## 1. P1 外壳（T1–T8）

- [x] 1.1 `tabs.ts` 增加 `Tab.group` 字段与 `groupsOf` / `setGroup` / `defaultGroup` / `rememberGroup` 纯函数（先写 `tests/unit/tabs-groups.test.ts`：分组保序计数、默认分组回退、最近分组去重上限 8）
- [x] 1.2 设置新增 `filesCollapsed` / `collapsedGroups` / `recentGroups` / `railWidth` / `watermarkEnabled` 与默认值，`SettingsStore` patch 合并保留旧字段
- [x] 1.3 建立设计令牌：`styles/{tokens,base,rail,ctxbar,files,statusbar,terminal,dialogs}.css`，打包 Inter + JetBrains Mono（latin 子集 OFL），`main.tsx` 按序导入
- [x] 1.4 品牌组件 `BrandLockup`（32px 高、原色不改）与 `BrandMark`（水印用），`data-testid="brand-lockup"`
- [x] 1.5 抽取 `useSessionRuntime`（连接/端口/凭据/OSC7/关闭/重连，原样搬移不改行为），`App.tsx` 改为消费；单测与 `terminal.spec.ts`/`tabs.spec.ts` 全绿
- [x] 1.6 `Rail` + `GroupBlock` + `TabRow`：分组按首次出现顺序聚合、分组独立折叠并持久化、状态点四态、选中态（青绿底 + 左侧 2px 细线）、关闭按钮仅悬停/选中可见
- [x] 1.7 `Menu` 通用右键菜单：会话行支持双击改名、右键「重命名 / 移动到分组… / 关闭」；关闭后优先激活右侧邻居
- [x] 1.8 `ContextBar` 骨架：名称 / 路径（cwd → 初始目录 → `~` 降级链） / 连接状态，与终端同底色、无分割线
- [x] 1.9 `StatusBar` 骨架：28px 高、横贯整窗、右对齐占位
- [x] 1.10 无边框窗口：`frame:false` / `titleBarStyle:'hidden'`，`main/window.ts` 提供最小化 / 切换最大化 / 关闭 / 查询状态与 `window:maximized` 事件；渲染层三键放上下文栏最右，拖拽区与双击最大化
- [x] 1.11 设置与主机管理入口迁到 rail 底部工具行（折叠 / 设置 / 主机），删除 `.titlebar`，`sidebarCollapsed` 语义改为 56px 窄条并持久化
- [x] 1.12 e2e 迁移：`session-sidebar.spec.ts` → `rail.spec.ts`，`tabs.spec.ts` 改侧栏断言，新增 `shell.spec.ts`（无顶栏、上下文栏、降级、三键）
- [x] 1.13 P1 门禁：`pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e` 全绿；截图与 `docs/design/terminal-workbench-16x10@2x.png` 并排比对（文件面板仍为远端形态）

## 2. P2 文件面板（T9–T14）

- [x] 2.1 主进程 `localfs`：`listDir/mkdir/rename/remove/homeDir`，绝对路径 / 存在性 / 类型校验，错误码 `E_LOCALFS_*`，含 `tests/unit/localfs.test.ts`
- [x] 2.2 `localfs:*` IPC 通道 + preload `api.localFs.*` 白名单
- [x] 2.3 本地 git：`parsePorcelainZ` 解析（M/A/D/U/R、`-z`、含空格路径）与 `localGitStatus`（`execFile` 3s 超时、5s 缓存、非仓库返回空），含单测
- [x] 2.4 `SessionManager.exec(sessionId, command, timeoutMs)`：仅内部可用，超时 `E_EXEC_TIMEOUT`、本地会话 `E_NO_EXEC`，含集成测试
- [x] 2.5 远端 git：经 `SessionManager.exec` 执行 `rev-parse` / `status --porcelain`，`git:status` 通道按 `source` 分流
- [x] 2.6 `FileSource` 抽象 + `FilesPane` / `TreeView` 重构（先做远端等价重构），迁移 `panel-binding` / `panel-refresh` / `panel-resize` 选择器
- [x] 2.7 本地 `FileSource` 接入：本地会话显示本机目录，切换会话带 `sourceEpoch` 竞态守卫
- [x] 2.8 头部五操作：搜索文件（根内递归、深度/条数上限 500、可取消、超时保留已得结果）、新建文件、新建目录、刷新、全部折叠
- [x] 2.9 右键菜单与底部状态条承接重命名 / 删除 / 上传 / 下载 / 隐藏文件 / 跟随；本地源不提供上传与下载
- [x] 2.10 文件面板折叠为 40px 窄条（保留展开入口）与宽度拖拽持久化（220–480，≤ 窗口宽一半）
- [x] 2.11 git 标记注入树行（`git-mark-<path>`）与上下文栏分支 pill（`ctxbar-branch`，防抖 500ms、非仓库整块隐藏）
- [x] 2.12 P2 门禁：本地/远端两种会话各自可用，`pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e` 全绿

## 3. P3 指标、浮层与收尾（T15–T18）

- [x] 3.1 `shared/metrics.ts` 阈值纯函数 `levelOf` / `formatMetric`，边界 49/50/150、69/70/90、74/75/90 写进单测
- [x] 3.2 `main/metrics` 采样器：2s 整机 CPU/内存、5s SSH-only exec RTT（本地与无会话为 `null`）、变化阈值推送、依赖注入可测
- [x] 3.3 指标 IPC：`metrics:setTarget` 与 `metrics:update` 事件 + preload 订阅
- [x] 3.4 `StatusBar` 渲染三项指标：右对齐、等宽数字、`data-level` 着色、本地会话 Network 显示 `—`、失败降级不弹错
- [x] 3.5 `hints` 导出候选视图 `candidates(): CandidateView[]`（文本 + 来源 + 命中区间 + 上限），虚影行为不变
- [x] 3.6 `CompletionPopover`：浮层锚定输入行上方、↑↓ 移高亮、Tab 接受高亮项、Esc 关闭、点击接受、Enter 不拦截（回归锁 `hints-decide-key.test.ts`）
- [x] 3.7 当前输入行高亮：xterm `registerDecoration` 跟随光标行，不拦截输入、失焦移除
- [x] 3.8 品牌水印：`BrandMark` 固定终端右下、200px、8% 透明度、`pointer-events:none`，受 `watermarkEnabled` 控制
- [x] 3.9 无障碍与动效收尾：Tab 顺序、`aria-label`、focus-visible、`prefers-reduced-motion` 关闭呼吸动画
- [x] 3.10 P3 门禁：`pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e` 全绿；应用截图与设计稿并排比对，差异仅允许「底部无输入卡」


