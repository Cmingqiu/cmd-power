# 弹框磨砂悬浮外壳与设置分类导航

| 项 | 值 |
|---|---|
| 日期 | 2026-12-17 |
| 规模 | N（新增共享弹框外壳，迁移 8 种弹框并重排设置弹框） |
| 改动文件 | 新增 `src/renderer/src/DialogShell.tsx`、`tests/e2e/dialog-shell.spec.ts`、`tests/e2e/settings-nav.spec.ts`；修改 `src/renderer/src/SettingsDialog.tsx`、`dialogs.tsx`、`KnownHostsDialog.tsx`、`shell/WindowControls.tsx`、`styles/dialogs.css`、`styles.css`、`styles/tokens.css`、`GLOSSARY.md` 及 7 个相关 e2e 文件 |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`pnpm test`（45 files / 572 tests）、改动后主实现的全量 `pnpm test:e2e`（59 passed / 4 skipped）、review 修复后的改动目标 e2e（4 passed）、视觉几何检查与截图；未覆盖：真实 Linux 目标（3 例跳过）、静默安装（1 例跳过）；最终全量重跑有既有 hint 偶发失败，见「风险与未验证项」 |

## 改了什么

全部 8 种弹框改用同一套深色磨砂悬浮外壳：16px 圆角、细亮边与顶部高光、双层投影、固定头部、可滚动内容区、可选固定页脚、与终端窗口同路径的 × 关闭键和 `Esc` 键位提示。Esc 只关闭最上层弹框，输入法组字时不误关，点击遮罩不关闭。设置弹框改为左侧四分类导航，右侧只显示并滚动当前分类；每次打开回到「输入提示」，切换分类或关闭前提交片段与初始化命令草稿。

## 影响面

- 直接调用方：`App.tsx:594` 的 `HostsDialog`、`:616` 的 `SettingsDialog`、`:630` 的 `KnownHostsDialog`、`:633` 的 `ConfirmDialog`、`:648` 的 `HostKeyDialog`、`:651` 的 `PasswordDialog` 都改为使用新外壳；`shell/rail/Rail.tsx:179` 与 `files/FilesPane.tsx:759` 的 `PromptDialog`、`:788` 的 `ConflictDialog`、`:800` 的 `ConfirmDialog` 同步迁移。
- 嵌套关系：`KnownHostsDialog.tsx:73` 内的 `ConfirmDialog` 独立 portal 到 body，靠叠层栈排在父层之上；Esc 先关确认。
- 关闭图形：`WindowControls.tsx:80` 新导出 `CloseIcon`，窗口关闭键（`:73`）与 `DialogShell.tsx:93` 共用同一个 SVG path，窗口三键行为未改。
- 样式：`styles.css` 中原有的弹框、主机列表、设置项旧样式已移除并改写到 `styles/dialogs.css`；`styles/tokens.css:67` 将 `--r-modal` 改为 16px，并新增 `--shadow-float`。终端、文件面板等非弹框样式未迁移、未改视觉。
- 数据与业务：未改 `AppSettings`、设置落盘格式、IPC、主进程、连接/移动/文件操作。所有弹框原有可访问名称和业务按钮文案保留，包括冲突弹框的 `aria-label="同名文件"`（`dialogs.tsx:394`）。
- 未确认的调用方：用 `DialogShell`/`dialog-backdrop` 检索确认只有新外壳渲染该遮罩；`PromptDialog` 调用方仍为 `Rail.tsx:179` 与 `FilesPane.tsx:759`，其余调用方都经 App 的固定弹框挂载点。

## 实现核心

1. **用有序栈和单一文档级捕获监听统一 Esc。** `DialogShell.tsx:24` 的 `onDocumentKeyDown` 只找栈顶关闭入口；`:61-66` 的 mount effect 注册/清理入口，`:39` 的 `removeLayer` 在栈空时移除监听。`onClose` 放在 ref（`:55-58`）里，避免调用方传入新函数时重排/重建栈项。非组字 Esc 先 `preventDefault` 与 `stopPropagation`，不会漏给终端。`createPortal(..., document.body)`（`:72`）同时解决侧栏 `backdrop-filter` 包含块裁切和嵌套确认被父弹框裁切的问题，遮罩 z-index 随栈深度递增。
2. **把弹框结构收敛到 `DialogShell`，业务状态留在原组件。** Hosts、KnownHosts、HostKey、Password、Prompt、Confirm、Conflict 全部删除各自重复的遮罩/头部；表单提交类按钮（主机的「添加主机」）仍在表单内，密码、通用输入、确认类弹框的弹框级操作放进固定页脚，密码/输入类用 `useId()` 的表单 id 关联提交按钮，不改变回车提交与业务回调。
3. **设置草稿单独有提交路径。** `SettingsDialog.tsx:61` 的 `commitDrafts` 串起既有 `saveSnippets` 与 `saveInitCommand`；`selectCategory`（`:66`）、`requestClose`（`:72`）及「已知主机」入口（`:78`）先提交再切类或关闭，保留 onBlur 保存。左栏（`:353`）为纵向 `tablist`，四类面板一次只渲染一个，`onCategoryKeyDown`（`:82`）处理 ↑/↓/Home/End 并把焦点带到新 tab；每次挂载 `category` 初始为 `'hints'`（`:30`）。
4. **样式集中到弹框分区。** `styles/dialogs.css` 实现磨砂面板、固定头/滚动体/固定脚、输入控件、主机列表和设置双栏；`:486-490` 为裁切容器里的主机列表恢复内缩 `focus-visible` 框；`:659` 的减少动效规则同时取消遮罩/面板动画和复用 `.wincontrols__btn` 的关闭键过渡。

## 架构

```mermaid
flowchart LR
  App["App.tsx（未改挂载点）"] --> Settings["SettingsDialog.tsx"]
  App --> Dialogs["dialogs.tsx"]
  App --> Known["KnownHostsDialog.tsx"]
  Settings --> Shell["DialogShell.tsx"]
  Dialogs --> Shell
  Known --> Shell
  Shell --> Icon["CloseIcon（WindowControls.tsx）"]
  Shell --> Portal["createPortal(document.body)"]
  Shell --> Escape["onDocumentKeyDown + stack"]
  Settings --> Styles["styles/dialogs.css + tokens.css"]
  Dialogs --> Styles
  Known --> Styles
```

## 流程

```mermaid
flowchart TD
  Mount["DialogShell mount effect"] --> Push["stack.push(entry) + ensureListener"]
  Key["onDocumentKeyDown（capture）"] --> Top{"栈顶存在且非组字?"}
  Top -- 否 --> Pass["忽略 / 输入法自己消费"]
  Top -- 是 --> Stop["preventDefault + stopPropagation"]
  Stop --> Close["栈顶 entry.close → onCloseRef.current"]
  Select["SettingsDialog selectCategory / requestClose"] --> Commit["commitDrafts → saveSnippets + saveInitCommand"]
  Commit --> Save["props.onChange → App updateSettings（未改）"]
  Close --> Unmount["cleanup → removeLayer"]
```

未新增异步流程或并发状态，只有既有设置通过回调交给 App 串行落盘，因此不画时序图。

## 风险与未验证项

- **最终全量 e2e 有既有 hint 偶发失败。** review 修复后连续三次全量重跑都出现 1–2 项既有 hint 用例超时：`hints.spec.ts:428`（本地终端多候选浮层）或 `ssh-terminal-hint-persistence.spec.ts:154`（SSH 远端 Tab 后提示恢复），最近一次为 57 passed / 2 failed / 4 skipped；`hints.spec.ts` 单独重跑 7/7 通过，`ssh-terminal-hint-persistence.spec.ts` 连续重跑 3 遍 9/9 通过；review 修复前一次全量 59 passed / 4 skipped，且 `docs/changes/2026-12-16-fix-move-group-dialog-and-ssh-default.md:46` 已记录过同类 hint 偶发失败。失败不在本次改动的弹框路径上，未改相关逻辑或测试；但因此不能把最终状态称作全量稳定全绿，仍需后续单独定位 hint 时序问题。
- 既有跳过项未在本轮补测：3 例真实 Linux 目标（`real-target.spec.ts`），1 例静默安装后的可执行文件（`packaged.spec.ts`）；本轮只在本机 Windows Electron 环境验证。
- 未新增焦点陷阱、通用初始聚焦或关闭后焦点归还（规范明确的非目标）。`aria-modal` 被移除以免在无焦点约束时宣称完整模态语义；Esc 与关闭键仍按要求工作。
- 设置四类 JSX 在同一组件内逐类列出，保持字段原位、可读且不引入通用面板框架；后续若频繁新增分类，可再抽数据驱动结构。页脚「取消 + 主操作」结构在几个小组件中重复，未提前抽象，避免为 5 处小 JSX 增加配置层。
- 玻璃模糊与 24px 背景虚化有合成成本，但面板 94–95% 不透明保证文字对比；视觉检查只在 1280×800 与 960×640 两个窗口尺寸做，未量化低端 GPU 帧率。

## 验证证据

| 命令 / 检查 | 结果 |
|---|---|
| `pnpm typecheck` | 通过，无输出 |
| `pnpm lint` | 通过，无错误 |
| `pnpm test` | 通过：45 test files / 572 tests；node-pty 仍打印既有 `AttachConsole failed` 噪声 |
| 主实现后 `pnpm test:e2e` | 通过：59 passed / 4 skipped（4.0 分钟），含 `connect`、`dialog-shell`、`known-hosts`、`settings-nav` 等全部 59 个可运行用例 |
| review 修复后 `pnpm exec playwright test tests/e2e/settings-nav.spec.ts tests/e2e/dialog-shell.spec.ts tests/e2e/connect.spec.ts` | 通过：4 passed（15.4 秒）；覆盖新增的 Tab、×/切类草稿提交、减少动效、同名文件精确名称 |
| 样式清理后重建并运行 `tests/e2e/connect.spec.ts`、`known-hosts.spec.ts`、`dialog-shell.spec.ts`、`settings-nav.spec.ts` | 通过：5 passed（20.0 秒） |
| `pnpm exec playwright test tests/e2e/hints.spec.ts` | 通过：7 passed（48.2 秒），复验 hint 失败为偶发 |
| `pnpm exec playwright test tests/e2e/ssh-terminal-hint-persistence.spec.ts --repeat-each=3` | 通过：9 passed（43.2 秒） |
| `.scratch/visual-dialogs.mjs` 手动几何/截图检查 | 设置 1280×800 为 760×680、圆角 16px、阴影/背景/模糊计算值符合设计；最小 960×640 时设置 760×550 完整在视口；18 主机列表内容高度 1402 vs 视口 629，滚到底后头部 y 坐标不变；减少动效时遮罩/面板 `animation-name: none`；截图见 `.scratch/dialog-shots/`（未入库） |
