# cmdpower 终端工作台 UI 重构 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> **完成状态口径（2026-12-15）：** 本文件的步骤勾选框是实施期清单，历史过程中未逐项维护，**不代表未完成**；完成状态以同目录 `tasks.md`（35/35）与 `openspec status` 为准——P1–P3 已全部完成并归档前验证（`docs/changes/2026-12-15-p3-metrics-popover-terminal.md`）。

**Goal:** 把 cmdpower 的渲染层换成设计稿里的无标题栏三栏工作台，并补齐会话分组、上下文栏（路径/分支）、双源文件面板与系统指标四项能力，SSH/PTY/补全逻辑行为不变。

**Architecture:** 从 `App.tsx` 抽出会话生命周期到 `useSessionRuntime`，用 `AppShell → Rail / ContextBar / StatusBar / FilesPane` 重组外壳；主进程新增 `localfs`、`git`、`ssh exec`、`metrics`、无边框 `window` 五块能力，全部沿用现有 `IpcResult<T>` 契约；文件面板抽出 `FileSource` 适配器，远端 SFTP 与本地 fs 共用 `TreeView`。

**Tech Stack:** Electron 45 + React 19 + xterm 6 + electron-vite，vitest（node 环境）+ Playwright e2e，纯 CSS 设计令牌，无 UI 框架。

**Spec:** `openspec/changes/terminal-workbench-ui/specs/`（6 个能力，36 条 Requirement）；技术决策 `design.md`；视觉基准 `docs/design/terminal-workbench-16x10@2x.png`。

## Global Constraints

- 会话栏默认 252px（220–320 可拖），折叠 56px；文件面板默认 292px（220–480，且 ≤ 窗口宽一半），折叠 40px；状态栏 28px。
- 强调色 `#3FBF9A` / 深 `#23866F` / 浅 `#72D8BC`；背景 `#0B0F14`；禁止蓝紫作主色（品牌 logo 除外）。
- 界面字体 Inter、终端 JetBrains Mono，随应用打包（OFL、latin 子集），缺失回退系统字体。
- 品牌 SVG 原样内联，**不得重新着色**；水印透明度 8%。
- 补全：**Enter 永不接受候选**；Tab 接受显式高亮项；Esc 关闭浮层。
- 本地会话的网络指标恒为 `—`，不得对外探测。
- 本地文件操作不做 root jail，但必须校验绝对路径/存在性/类型。
- 不改 `src/main/ssh/*`、`src/main/local/*`、`renderer/terminal/*`、`hints/*` 的既有行为；`SessionManager` 只新增 `exec` 方法。
- 新增设置字段必须有默认值且向后兼容；旧 `sidebarCollapsed` 语义改为「窄条」。
- Windows 优先；macOS 只做冒烟。无 UI 框架、无主题切换。

## Review Focus

1. **切换会话时的数据源竞态**：上一会话的目录/git 结果晚到，覆盖了当前会话的面板或分支 → 必须有「来源令牌」守卫。
2. **无边框窗口的 DPI 与最大化状态**：125%/150% 缩放下拖拽区、三键命中区、最大化图标是否同步。
3. **浮层与 xterm 的按键抢占**：浮层展开时 Enter/Esc/Tab 在密码提示、全屏程序、普通输入三种场景下的归属。
4. **本地 shell 不上报 OSC7 时的降级链**：路径、面板根、分支的显示不得空白或报错，且不得阻塞输入。
5. **远端 exec 并发与超时**：git/RTT 的 exec 与交互式 shell、断连、`initCommand` 同时发生时的超时与静默降级。

---

## P1 · 外壳

### Task 1: 分组纯函数与 Tab 数据模型

**Files:**
- Modify: `src/renderer/src/tabs.ts`
- Test: `tests/unit/tabs-groups.test.ts`（新建）、`tests/unit/tabs.test.ts`（不改）

**Interfaces:**
- Consumes: 现有 `TabsState`、`Tab`。
- Produces: `Tab.group: string`；`groupsOf(state): GroupView[]`（`{ name: string; tabs: Tab[]; count: number }`，按首次出现顺序）；`setGroup(state, id, group): TabsState`；`defaultGroup(kind, hostName, recentGroups): string`；`rememberGroup(recentGroups, name): string[]`（去重、最新在前、上限 8）。

- [ ] **Step 1: 写失败测试**

```ts
// tests/unit/tabs-groups.test.ts
import { describe, expect, it } from 'vitest'
import { addTab, defaultGroup, groupsOf, initialTabs, rememberGroup, setGroup, type Tab } from '../../src/renderer/src/tabs'

const tab = (id: string, group: string): Tab => ({
  id, kind: 'local', host: { id: 'local', name: '本地终端', host: 'localhost', port: 0, username: '', authKind: 'password', hasStoredSecret: false, source: 'manual' },
  title: id, status: 'connected', group,
})

describe('groupsOf', () => {
  it('按首次出现顺序聚合且计数正确', () => {
    const state = { tabs: [tab('a', 'Frontend'), tab('b', 'Backend'), tab('c', 'Frontend')], activeId: 'a' }
    expect(groupsOf(state).map((g) => [g.name, g.count])).toEqual([['Frontend', 2], ['Backend', 1]])
  })
  it('空状态返回空数组', () => {
    expect(groupsOf(initialTabs())).toEqual([])
  })
})

describe('defaultGroup', () => {
  it('优先最近分组', () => {
    expect(defaultGroup('local', '本地终端', ['Backend', 'Frontend'])).toBe('Backend')
  })
  it('没有最近分组时本地归 Local、SSH 归主机名', () => {
    expect(defaultGroup('local', '本地终端', [])).toBe('Local')
    expect(defaultGroup('ssh', 'prod-01', [])).toBe('prod-01')
  })
})

describe('rememberGroup', () => {
  it('去重、最新在前、上限 8', () => {
    const list = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    expect(rememberGroup(list, 'd')).toEqual(['d', 'a', 'b', 'c', 'e', 'f', 'g', 'h'])
    expect(rememberGroup(list, 'z')).toHaveLength(8)
    expect(rememberGroup(list, 'z')[0]).toBe('z')
  })
})

describe('setGroup', () => {
  it('只改目标会话的分组', () => {
    const state = addTab(initialTabs(), tab('a', 'Frontend'))
    expect(setGroup(state, 'a', 'Backend').tabs[0].group).toBe('Backend')
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run tests/unit/tabs-groups.test.ts`
Expected: FAIL（`groupsOf` / `setGroup` / `defaultGroup` / `rememberGroup` 未导出）

- [ ] **Step 3: 实现 `tabs.ts` 扩展**

在 `Tab` 上加 `group: string`；实现四个纯函数（`groupsOf` 用 `Map` 保序；`rememberGroup` 用 `[name, ...list.filter(x => x !== name)].slice(0, 8)`）；`addLocalTab` 的默认分组参数化。

- [ ] **Step 4: 跑测试与全量单测**

Run: `pnpm vitest run tests/unit/tabs-groups.test.ts tests/unit/tabs.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/tabs.ts tests/unit/tabs-groups.test.ts
git commit -m "feat(rail): group reducers for sessions"
```

### Task 2: 设置字段扩展

**Files:**
- Modify: `src/shared/ipc.ts`（`AppSettings` + `DEFAULT_APP_SETTINGS`）、`src/main/store/settings.ts`（patch 合并校验）
- Test: `tests/unit/settings-store.test.ts`

**Interfaces:**
- Consumes: 现有 `SettingsStore`。
- Produces: 新字段 `filesCollapsed: boolean`、`collapsedGroups: Record<string, boolean>`、`recentGroups: string[]`、`railWidth: number`、`watermarkEnabled: boolean`；`DEFAULT_APP_SETTINGS` 补齐对应默认值（`false` / `{}` / `[]` / `252` / `true`）。

- [ ] **Step 1: 写失败测试** —— 在 `tests/unit/settings-store.test.ts` 追加：

```ts
it('新增字段有默认值且 patch 合并保留其它字段', async () => {
  const store = new SettingsStore(await tmpDir())
  const loaded = await store.read()
  expect(loaded.railWidth).toBe(252)
  expect(loaded.watermarkEnabled).toBe(true)
  expect(loaded.recentGroups).toEqual([])
  const patched = await store.update({ filesCollapsed: true, recentGroups: ['Frontend'] })
  expect(patched.filesCollapsed).toBe(true)
  expect(patched.recentGroups).toEqual(['Frontend'])
  expect(patched.fontSize).toBe(loaded.fontSize)
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run tests/unit/settings-store.test.ts`
Expected: FAIL（字段不存在 / 类型不匹配）

- [ ] **Step 3: 实现字段与默认值**

只加字段与默认值，不改 `update` 的既有校验逻辑；`railWidth` 在 store 里夹取 220–320。

- [ ] **Step 4: 跑测试**

Run: `pnpm vitest run tests/unit/settings-store.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/shared/ipc.ts src/main/store/settings.ts tests/unit/settings-store.test.ts
git commit -m "feat(settings): add rail/files/metrics settings fields"
```

### Task 3: 设计令牌、字体与品牌组件

**Files:**
- Create: `src/renderer/src/styles/tokens.css`、`styles/base.css`、`styles/rail.css`、`styles/ctxbar.css`、`styles/files.css`、`styles/statusbar.css`、`styles/terminal.css`、`styles/dialogs.css`
- Create: `src/renderer/src/assets/fonts/inter-latin.woff2`、`jetbrains-mono-latin.woff2`
- Create: `src/renderer/src/shell/BrandLockup.tsx`、`src/renderer/src/shell/BrandMark.tsx`
- Modify: `src/renderer/src/main.tsx`（按序导入 8 个 CSS）

**Interfaces:**
- Produces: CSS 变量 `--bg-window/--bg-rail/--bg-center/--bg-files/--bg-status/--line/--ink(-2/-3/-4)/--accent(-d/-l)/--ok/--warn/--err/--info/--r-ctl/--r-modal`；`<BrandLockup />`（高 32px，`data-testid="brand-lockup"`）、`<BrandMark />`（水印用，原样内联 SVG）。

- [ ] **Step 1: 放入字体资源与令牌**

字体取自 Fontsource 的 latin 子集（OFL），`tokens.css` 写 `@font-face` 与全部变量；注释标明许可证文件位置。品牌 SVG 原样内联，`<defs>` 的 id 加 `brand-` 前缀避免与终端 SVG 冲突。

- [ ] **Step 2: 拆分样式文件并保留旧类**

新建 8 个 CSS 文件，先只写令牌/base 与各组件分区注释；`main.tsx` 按 `tokens → base → shell → rail → ctxbar → files → statusbar → terminal → dialogs` 顺序导入。旧 `styles.css` 暂留，供后续任务逐段迁移。

- [ ] **Step 3: 验证构建**

Run: `pnpm typecheck && pnpm lint && pnpm exec electron-vite build`
Expected: 全部通过，构建产物生成

- [ ] **Step 4: 目视验证字体与品牌**

Run: `pnpm dev`，确认左上角品牌锁版为原色、界面与终端分别为 Inter / JetBrains Mono。

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/assets src/renderer/src/styles src/renderer/src/shell/BrandLockup.tsx src/renderer/src/shell/BrandMark.tsx src/renderer/src/main.tsx
git commit -m "feat(shell): design tokens, bundled fonts and brand components"
```

### Task 4: 抽取 `useSessionRuntime`（行为保持）

**Files:**
- Create: `src/renderer/src/session/useSessionRuntime.ts`
- Modify: `src/renderer/src/App.tsx`（改为消费 hook）

**Interfaces:**
- Consumes: `api`、`tabs.ts`、`hints`、现有 App 内的 ref 与 effect。
- Produces: `useSessionRuntime(): { tabs: TabsState; active?: Tab; attempts: ...; openLocalTab(): void; openTab(host: HostSummary): void; closeTab(id: string): void; reconnect(id: string): void; setGroup(id, group): void }`；参数与返回值与现 `App.tsx` 一一对应，**不改任何行为**。

- [ ] **Step 1: 原样搬移**

把 `App.tsx` 中会话相关 state/ref/effect 与 `attempt/closeTabById/finalizeClose/reconnect` 搬进 hook，函数体不改一行；`App.tsx` 只解构使用。

- [ ] **Step 2: 跑单测与聚焦 e2e**

Run: `pnpm test && pnpm test:e2e tests/e2e/terminal.spec.ts tests/e2e/tabs.spec.ts`
Expected: 全部 PASS（行为未变）

- [ ] **Step 3: Commit**

```bash
git add src/renderer/src/session/useSessionRuntime.ts src/renderer/src/App.tsx
git commit -m "refactor(renderer): extract session runtime hook"
```

### Task 5: Rail（分组侧栏）与右键菜单

**Files:**
- Create: `src/renderer/src/shell/rail/Rail.tsx`、`rail/GroupBlock.tsx`、`rail/TabRow.tsx`、`shell/Menu.tsx`
- Modify: `src/renderer/src/styles/rail.css`、`src/renderer/src/App.tsx`（用 Rail 替换 SessionSidebar）、`src/renderer/src/styles.css`（删除 `.sidebar/.session*` 段）
- Delete: `src/renderer/src/SessionSidebar.tsx`
- Test: `tests/e2e/rail.spec.ts`（由 `session-sidebar.spec.ts` 改名并重写选择器）

**Interfaces:**
- Consumes: `groupsOf`（Task 1）、`useSessionRuntime`（Task 4）、`Menu`。
- Produces: `data-testid="rail"`、`rail-new`、`rail-collapse`、`group-<name>`、`tab-<title>`；会话行右键菜单项文本固定为「重命名」「移动到分组…」「关闭」。

- [ ] **Step 1: 写失败 e2e**

```ts
// tests/e2e/rail.spec.ts
test('分组按首次出现顺序渲染并可独立折叠', async () => {
  await launchApp(harness)
  await expect(page.getByTestId('group-Frontend')).toBeVisible()
  await page.getByTestId('group-Frontend').click()
  await expect(page.getByTestId('tab-Web App')).toBeHidden()
  await expect(page.getByTestId('group-Frontend')).toContainText('2')
})
test('会话右键菜单可改名与移动分组', async () => {
  await page.getByTestId('tab-Local').click({ button: 'right' })
  await page.getByText('移动到分组…').click()
  await page.getByLabel('分组').fill('Backend')
  await expect(page.getByTestId('group-Backend')).toContainText('1')
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm test:e2e tests/e2e/rail.spec.ts`
Expected: FAIL（`rail` testid 不存在）

- [ ] **Step 3: 实现 Rail 与 Menu**

分组头：名称 + 折叠图标（展开朝下、折叠朝右）+ 计数；标签行：状态点（connecting 脉冲 / connected 实心 / closed 空心 / failed 珊瑚）+ 名称 + 悬停或选中才显示的关闭按钮；选中态：青绿渐变底 + 左侧 2px 细线 + 亮色文字；底部工具行：折叠 / 设置 / 主机（图标 + tooltip）；折叠态宽 56px 只留状态点。`Menu` 用绝对定位、Esc/点击外部关闭、`role="menu"`。

- [ ] **Step 4: 迁移旧 e2e 选择器**

`tests/e2e/session-sidebar.spec.ts` 改成 `rail.spec.ts`；`tests/e2e/tabs.spec.ts` 中标签栏断言改为侧栏断言；其余 spec 里 `.sidebar` 选择器替换为 `[data-testid="rail"]`。

- [ ] **Step 5: 跑 e2e**

Run: `pnpm test:e2e tests/e2e/rail.spec.ts tests/e2e/tabs.spec.ts tests/e2e/settings.spec.ts`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/renderer/src/shell src/renderer/src/styles/rail.css src/renderer/src/styles.css src/renderer/src/App.tsx tests/e2e
git rm src/renderer/src/SessionSidebar.tsx
git commit -m "feat(shell): grouped session rail with context menu"
```

### Task 6: 上下文栏与状态栏骨架

**Files:**
- Create: `src/renderer/src/shell/ContextBar.tsx`、`shell/StatusBar.tsx`
- Modify: `src/renderer/src/styles/ctxbar.css`、`styles/statusbar.css`、`src/renderer/src/App.tsx`
- Test: `tests/e2e/shell.spec.ts`（新建）

**Interfaces:**
- Consumes: `active: Tab`、`groupsOf` 无关。
- Produces: `data-testid="ctxbar"`、`ctxbar-name`、`ctxbar-path`、`ctxbar-branch`（无分支时不渲染节点）、`ctxbar-state`；`data-testid="statusbar"`（内容在 Task 16 填充）。

- [ ] **Step 1: 写失败 e2e**

```ts
test('上下文栏展示名称/路径/状态且无第二条标签栏', async () => {
  await launchApp(harness)
  await expect(page.getByTestId('ctxbar-name')).toHaveText('本地终端')
  await expect(page.getByTestId('ctxbar-path')).not.toBeEmpty()
  await expect(page.getByTestId('ctxbar-state')).toContainText(/已连接|连接中/)
  await expect(page.locator('.titlebar')).toHaveCount(0)
})
test('本地会话拿不到目录时降级不报错', async () => {
  await launchApp(harness, { osc7: false })
  await expect(page.getByTestId('ctxbar-path')).not.toHaveText('')
  await expect(page.getByTestId('ctxbar-path')).not.toContainText('undefined')
})
```

- [ ] **Step 2: 跑测试确认失败** → Run: `pnpm test:e2e tests/e2e/shell.spec.ts`，Expected: FAIL

- [ ] **Step 3: 实现上下文栏与状态栏骨架**

路径优先 `tab.cwd`，其次会话初始目录（`session:openLocal` 返回的 `cwd`），再次 `~`；分支节点在 Task 14 前保持不渲染；状态文案四态；上下文栏 46px、无下边框、与终端同底色；状态栏 28px 占位。

- [ ] **Step 4: 跑 e2e** → Run: `pnpm test:e2e tests/e2e/shell.spec.ts tests/e2e/local-terminal.spec.ts`，Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/shell/ContextBar.tsx src/renderer/src/shell/StatusBar.tsx src/renderer/src/styles tests/e2e/shell.spec.ts
git commit -m "feat(shell): context bar and status bar skeleton"
```

### Task 7: 无边框窗口与自绘三键

**Files:**
- Create: `src/main/window.ts`
- Modify: `src/main/index.ts`（窗口参数 + 注册 IPC）、`src/shared/ipc.ts`（通道与事件）、`src/preload/index.ts`（`api.window.*`）、`src/renderer/src/shell/WindowControls.tsx`、`ContextBar.tsx`、`styles/shell.css`
- Test: `tests/e2e/shell.spec.ts` 追加

**Interfaces:**
- Produces: `api.window.minimize()/toggleMaximize()/close()/isMaximized()`、`api.window.onMaximized(cb)`；`data-testid="window-minimize|window-maximize|window-close"`。

- [ ] **Step 1: 写失败 e2e**

```ts
test('上下文栏最右有三个窗口控制且最大化图标随状态变化', async () => {
  await expect(page.getByTestId('window-minimize')).toBeVisible()
  await page.getByTestId('window-maximize').click()
  await expect(page.getByTestId('window-maximize')).toHaveAttribute('data-maximized', 'true')
  await page.getByTestId('window-close').click() // 由 e2e 主进程拦截并断言 close 被调用
})
```

- [ ] **Step 2: 实现主进程窗口模块**

`frame:false`（win32/linux）、`titleBarStyle:'hidden'`（darwin）、`backgroundColor:'#0b0f14'`、`minWidth:960`、`minHeight:640`；注册 minimize/toggleMaximize/close/isMaximized，并在 `maximize`/`unmaximize` 事件上推送 `window:maximized`。

- [ ] **Step 3: 实现渲染层三键与拖拽区**

`.rail__head`、`.ctxbar` 设 `-webkit-app-region: drag`，内部按钮 `no-drag`；双击拖拽区调用 `toggleMaximize`；三键 24–26px 命中区、`aria-label` 完整。

- [ ] **Step 4: 手工验证 DPI 与最大化**

Run: `pnpm dev`，在 100%/125%/150% 缩放下确认拖拽、双击最大化、图标状态与三键命中区一致。

- [ ] **Step 5: 跑 e2e** → Run: `pnpm test:e2e tests/e2e/shell.spec.ts tests/e2e/security.spec.ts`，Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/main/window.ts src/main/index.ts src/shared/ipc.ts src/preload/index.ts src/renderer/src/shell src/renderer/src/styles tests/e2e/shell.spec.ts
git commit -m "feat(window): frameless window with custom controls"
```

### Task 8: 设置/主机入口迁移与会话栏折叠

**Files:**
- Modify: `src/renderer/src/shell/rail/Rail.tsx`、`src/renderer/src/App.tsx`、`src/renderer/src/styles/rail.css`、`src/main/window.ts`（可选：拖拽区样式）
- Test: `tests/e2e/settings.spec.ts`、`tests/e2e/shell.spec.ts` 追加

**Interfaces:**
- Consumes: 现有 `SettingsDialog`、`HostsDialog`。
- Produces: `data-testid="rail-settings"`、`rail-hosts`、`rail-collapse`；折叠态宽 56px。

- [ ] **Step 1: 写失败 e2e** —— 断言 `.titlebar` 里的设置/主机按钮已不存在，`rail-settings` 点击后打开设置弹窗；`rail-collapse` 后 rail 宽度为 56 且重启保持。

- [ ] **Step 2: 实现入口迁移**（打开方式与弹窗参数不变；`sidebarCollapsed` 改为窄条语义并持久化）

- [ ] **Step 3: 跑 e2e** → Run: `pnpm test:e2e tests/e2e/settings.spec.ts tests/e2e/shell.spec.ts tests/e2e/host-form.spec.ts`，Expected: PASS

- [ ] **Step 4: P1 全量门禁**

Run: `pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e`
Expected: 全绿；截图与 `docs/design/terminal-workbench-16x10@2x.png` 并排比对（文件面板仍为远端形态）

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(shell): move settings/hosts entry into rail footer"
```

---

## P2 · 文件面板

### Task 9: 本地文件系统通道

**Files:**
- Create: `src/main/localfs/index.ts`、`src/shared/ipc.ts`（通道与 DTO）、`src/preload/index.ts`（`api.localFs.*`）、`src/main/ipc.ts`（注册）
- Test: `tests/unit/localfs.test.ts`

**Interfaces:**
- Produces: `LocalEntryDto = { name; path; type: 'dir'|'file'|'other'; size; mtime; isHidden }`；`listDir(path)`、`mkdir(path)`、`rename(from,to)`、`remove(path,kind)`、`homeDir()`；错误码 `E_LOCALFS_PATH | E_LOCALFS_MISSING | E_LOCALFS_TYPE | E_LOCALFS_DENIED`。

- [ ] **Step 1: 写失败测试**

```ts
it('列出目录并按 目录优先/名称 排序', async () => {
  const root = await makeTempTree({ 'b.txt': 'x', 'a/': null, 'c.txt': 'y' })
  const entries = await listDir(root)
  expect(entries.map((e) => e.name)).toEqual(['a', 'b.txt', 'c.txt'])
})
it('相对路径被拒绝', async () => {
  await expect(listDir('relative/dir')).rejects.toMatchObject({ code: 'E_LOCALFS_PATH' })
})
it('remove 的 kind 与实际类型不符时拒绝', async () => {
  const root = await makeTempTree({ 'f.txt': 'x' })
  await expect(remove(join(root, 'f.txt'), 'dir')).rejects.toMatchObject({ code: 'E_LOCALFS_TYPE' })
})
```

- [ ] **Step 2: 跑测试确认失败** → Run: `pnpm vitest run tests/unit/localfs.test.ts`，Expected: FAIL

- [ ] **Step 3: 实现 localfs 与 IPC**

`path.isAbsolute` 校验、`fs.stat` 判定类型、`fs.readdir({ withFileTypes: true })`、隐藏项按 Windows 的 `hidden` 属性与 `.` 前缀判定；IPC 返回 `IpcResult`，错误统一 `code/message`。

- [ ] **Step 4: 跑测试与 typecheck** → Run: `pnpm vitest run tests/unit/localfs.test.ts && pnpm typecheck`，Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/main/localfs src/main/ipc.ts src/shared/ipc.ts src/preload/index.ts tests/unit/localfs.test.ts
git commit -m "feat(fs): local filesystem channel"
```

### Task 10: git 状态服务（本地）

**Files:**
- Create: `src/main/git/status.ts`、`src/main/git/parse.ts`
- Test: `tests/unit/git-parse.test.ts`、`tests/unit/git-status.test.ts`

**Interfaces:**
- Produces: `parsePorcelainZ(stdout: string): Record<string, GitMark>`（`GitMark = 'M'|'A'|'D'|'U'|'R'`）；`localGitStatus(path): Promise<GitStatusDto>`，`GitStatusDto = { branch: string | null; changes: Record<string, GitMark> | null }`；失败返回 `{ branch: null, changes: null }`。

- [ ] **Step 1: 写失败测试**

```ts
it('解析 porcelain -z 的修改/新增/删除/未跟踪/重命名', () => {
  const raw = ' M src/a.ts\0A  src/b.ts\0 D src/c.ts\0?? src/d.ts\0R  src/old.ts\0src/new.ts\0'
  expect(parsePorcelainZ(raw)).toEqual({ 'src/a.ts': 'M', 'src/b.ts': 'A', 'src/c.ts': 'D', 'src/d.ts': 'U', 'src/new.ts': 'R' })
})
it('非仓库返回空且不抛错', async () => {
  expect(await localGitStatus(await makeTempDir())).toEqual({ branch: null, changes: null })
})
```

- [ ] **Step 2: 跑测试确认失败** → Run: `pnpm vitest run tests/unit/git-parse.test.ts tests/unit/git-status.test.ts`，Expected: FAIL

- [ ] **Step 3: 实现解析与本地查询**

按 `\0` 切分、两位状态码映射、重命名取目标路径、路径统一正斜杠；`execFile('git', ['-C', path, ...], { timeout: 3000 })`，5s 缓存按 `path` 建 key，失败吞掉返回空。

- [ ] **Step 4: 跑测试** → Run: `pnpm vitest run tests/unit/git-parse.test.ts tests/unit/git-status.test.ts`，Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/main/git tests/unit/git-parse.test.ts tests/unit/git-status.test.ts
git commit -m "feat(git): local status service with porcelain parser"
```

### Task 11: `SessionManager.exec` 与远端 git

**Files:**
- Modify: `src/main/ssh/sessions.ts`（新增 `exec`）、`src/main/git/status.ts`（远端分支）、`src/main/ipc.ts`（`git:status` 注册）
- Test: `tests/integration/sessions.test.ts` 追加

**Interfaces:**
- Produces: `SessionManager.exec(sessionId: string, command: string, timeoutMs = 3000): Promise<{ code: number | null; stdout: string }>`；本地会话抛 `E_NO_EXEC`；`remoteGitStatus(sessions, sessionId, path)`。

- [ ] **Step 1: 写失败测试**（用现有假 SSH client 的 `exec` 桩）

```ts
it('exec 返回 stdout 与退出码', async () => {
  const manager = makeManager(fakeClient({ stdout: 'main\n', code: 0 }))
  await expect(manager.exec('s1', 'git rev-parse --abbrev-ref HEAD')).resolves.toEqual({ code: 0, stdout: 'main\n' })
})
it('超时抛 E_EXEC_TIMEOUT 且不影响后续调用', async () => {
  const manager = makeManager(fakeClient({ hang: true }))
  await expect(manager.exec('s1', ':', 50)).rejects.toMatchObject({ code: 'E_EXEC_TIMEOUT' })
  await expect(manager.exec('s1', ':', 500)).rejects.toBeDefined() // 会话仍在
})
it('本地会话 exec 抛 E_NO_EXEC', async () => { ... })
```

- [ ] **Step 2: 跑测试确认失败** → Run: `pnpm vitest run tests/integration/sessions.test.ts`，Expected: FAIL

- [ ] **Step 3: 实现 exec 与远端 git**

`lease.connection.client.exec(command, cb)` 收集 stdout、设置定时器 `stream.close()`；远端 git 用 `git -C <单引号转义> rev-parse --abbrev-ref HEAD` 与 `git -C ... status --porcelain=v1 -z`，退出码非 0 返回空；`git:status` 通道按 `source` 分流。

- [ ] **Step 4: 跑测试** → Run: `pnpm vitest run tests/integration/sessions.test.ts && pnpm typecheck`，Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/main/ssh/sessions.ts src/main/git/status.ts src/main/ipc.ts tests/integration/sessions.test.ts
git commit -m "feat(ssh): session exec channel for git and probes"
```

### Task 12: `FileSource` 抽象与 `FilesPane`/`TreeView` 重构（远端等价）

**Files:**
- Create: `src/renderer/src/files/FilesPane.tsx`、`files/TreeView.tsx`、`files/source.ts`（remote adapter）
- Modify: `src/renderer/src/App.tsx`、`src/renderer/src/styles/files.css`、删除旧 `FilePanel.tsx` 中树渲染部分
- Test: `tests/unit/file-source.test.ts`、`tests/e2e/panel-*.spec.ts` 选择器迁移

**Interfaces:**
- Consumes: 现有 `fs:*` IPC。
- Produces: `TreeEntry`、`FileSource`（`kind/root/list/mkdir/rename/remove/supportsTransfer/search?`）；`data-testid="files-pane"`、`files-search|files-new-file|files-new-folder|files-refresh|files-collapse-all`、`tree-row-<path>`。

- [ ] **Step 1: 写失败单测**（adapter 把 `RemoteEntryDto` 映射为 `TreeEntry`，git 注入留空）

- [ ] **Step 2: 实现 FilesPane + TreeView（远端）**，迁移 `panel-resize.spec.ts` 的「六个按钮」断言为五操作；`panel-binding/refresh` 改用 testid。

- [ ] **Step 3: 跑 e2e** → Run: `pnpm test:e2e tests/e2e/panel-binding.spec.ts tests/e2e/panel-refresh.spec.ts tests/e2e/panel-resize.spec.ts`，Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add src/renderer/src/files src/renderer/src/App.tsx src/renderer/src/styles tests
git commit -m "refactor(files): data-source adapter and shared tree view"
```

### Task 13: 本地数据源、搜索、全部折叠与操作保留

**Files:**
- Create: `src/renderer/src/files/source-local.ts`
- Modify: `src/renderer/src/files/FilesPane.tsx`、`TreeView.tsx`、`styles/files.css`
- Test: `tests/e2e/files-local.spec.ts`

**Interfaces:**
- Consumes: `api.localFs.*`（Task 9）、`FileSource`（Task 12）。
- Produces: 本地 `FileSource`（`supportsTransfer: false`）；搜索 `search(prefix, query, signal)` 上限 500、深度 8；右键菜单项「重命名 / 删除 / 在系统文件管理器中显示」；`data-testid="files-statusbar"`。

- [ ] **Step 1: 写失败 e2e**

```ts
test('本地会话显示本机目录且没有上传/下载', async () => {
  await launchApp(harness, { kind: 'local' })
  await expect(page.getByTestId('files-pane')).toBeVisible()
  await page.getByTestId('tree-row-src').click({ button: 'right' })
  await expect(page.getByText('上传')).toHaveCount(0)
  await expect(page.getByText('删除')).toBeVisible()
})
test('切换会话时数据源跟随且旧结果不回写', async () => {
  await openSshTab() // 假 SSH 服务器
  await switchToLocal()
  await expect(page.getByTestId('files-pane')).toContainText('src') // 本地树
  await expect(page.getByTestId('files-pane')).not.toContainText('/var')
})
test('搜索可取消且保留已得结果', async () => { ... })
```

- [ ] **Step 2: 跑测试确认失败** → Run: `pnpm test:e2e tests/e2e/files-local.spec.ts`，Expected: FAIL

- [ ] **Step 3: 实现本地源与竞态守卫**

每次切源自增 `sourceEpoch`，异步结果回写前比对 epoch，不同则丢弃（Review Focus 1）；本地搜索用 `localfs` 递归并 `AbortSignal` 取消；「全部折叠」清空展开集合并保留根。

- [ ] **Step 4: 跑 e2e** → Run: `pnpm test:e2e tests/e2e/files-local.spec.ts tests/e2e/panel-*.spec.ts`，Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/files src/renderer/src/styles tests/e2e/files-local.spec.ts
git commit -m "feat(files): local data source, search and collapse-all"
```

### Task 14: git 标记与上下文栏分支

**Files:**
- Modify: `src/renderer/src/shell/ContextBar.tsx`、`src/renderer/src/files/TreeView.tsx`、`src/renderer/src/files/FilesPane.tsx`、`src/shared/ipc.ts`
- Test: `tests/unit/git-marks.test.ts`、`tests/e2e/git.spec.ts`

**Interfaces:**
- Consumes: `api.git.status({ source, path, sessionId? })`（Task 10/11）。
- Produces: `data-testid="ctxbar-branch"`（有分支才渲染）；树行右侧 `data-testid="git-mark-<path>"`。

- [ ] **Step 1: 写失败 e2e**（临时 git 仓库：改一个文件、新增一个未跟踪文件）

```ts
test('仓库内显示分支与 M/U 标记', async () => {
  await expect(page.getByTestId('ctxbar-branch')).toHaveText('main')
  await expect(page.getByTestId('git-mark-src/a.ts')).toHaveText('M')
  await expect(page.getByTestId('git-mark-src/untracked.ts')).toHaveText('U')
})
test('非仓库目录隐藏分支且无标记', async () => { ... })
```

- [ ] **Step 2: 实现查询接线**（cwd 变化与刷新按钮触发，500ms 防抖，失败静默）

- [ ] **Step 3: 跑测试** → Run: `pnpm test:e2e tests/e2e/git.spec.ts && pnpm vitest run tests/unit/git-marks.test.ts`，Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add src/renderer/src/shell/ContextBar.tsx src/renderer/src/files src/shared/ipc.ts tests/e2e/git.spec.ts tests/unit/git-marks.test.ts
git commit -m "feat(git): branch pill and tree markers"
```

---

## P3 · 指标、浮层与收尾

### Task 15: 系统指标采样器

**Files:**
- Create: `src/main/metrics/index.ts`、`src/shared/metrics.ts`
- Modify: `src/main/index.ts`（启动采样）、`src/main/ipc.ts`（`metrics:setTarget`）、`src/shared/ipc.ts`、`src/preload/index.ts`
- Test: `tests/unit/metrics.test.ts`

**Interfaces:**
- Produces: `SystemMetrics`；`createMetrics({ now, cpuSnapshot, exec, send, intervalMs })`（依赖注入）；`levelOf(kind, value): 'ok' | 'warn' | 'danger'`；`formatMetric(kind, value)`；`api.metrics.setTarget({ sessionId: string | null })`、`api.metrics.onUpdate(cb)`。

- [ ] **Step 1: 写失败测试**

```ts
it('阈值边界', () => {
  expect(levelOf('network', 49)).toBe('ok'); expect(levelOf('network', 50)).toBe('warn')
  expect(levelOf('network', 151)).toBe('danger'); expect(levelOf('cpu', 70)).toBe('warn')
  expect(levelOf('memory', 75)).toBe('warn'); expect(levelOf('memory', 91)).toBe('danger')
})
it('本地/无会话时 rtt 为 null 且不调用 exec', async () => {
  const exec = vi.fn(); const send = vi.fn()
  const m = createMetrics({ exec, send, getTarget: () => null })
  await m.tick(); expect(exec).not.toHaveBeenCalled(); expect(send.mock.calls[0][0].rtt).toBeNull()
})
it('exec 超时降级为 null 且不中断采样', async () => { ... })
```

- [ ] **Step 2: 实现采样器**（2s CPU/内存、5s RTT、变化阈值推送、滑动窗口 CPU 差分、单飞探测）

- [ ] **Step 3: 跑测试** → Run: `pnpm vitest run tests/unit/metrics.test.ts`，Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add src/main/metrics src/shared/metrics.ts src/shared/ipc.ts src/main/ipc.ts src/preload/index.ts src/main/index.ts tests/unit/metrics.test.ts
git commit -m "feat(metrics): system metrics sampler with thresholds"
```

### Task 16: 状态栏指标渲染

**Files:**
- Modify: `src/renderer/src/shell/StatusBar.tsx`、`styles/statusbar.css`
- Test: `tests/e2e/metrics.spec.ts`

**Interfaces:**
- Consumes: `api.metrics.onUpdate`、`levelOf`、`formatMetric`。
- Produces: `data-testid="metric-network|cpu|memory"`，值节点带 `data-level="ok|warn|danger"`。

- [ ] **Step 1: 写失败 e2e**（注入假指标事件）

```ts
test('本地会话 Network 为 —，CPU 越界变琥珀', async () => {
  await pushMetrics({ cpu: 75, memoryUsed: 4.8, memoryTotal: 16, rtt: null })
  await expect(page.getByTestId('metric-network')).toContainText('—')
  await expect(page.getByTestId('metric-cpu')).toContainText('75%')
  await expect(page.getByTestId('metric-cpu')).toHaveAttribute('data-level', 'warn')
})
```

- [ ] **Step 2: 实现渲染与着色**（tab 切换时 `setTarget`；等宽数字；`—` 用中性色）

- [ ] **Step 3: 跑 e2e** → Run: `pnpm test:e2e tests/e2e/metrics.spec.ts`，Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add src/renderer/src/shell/StatusBar.tsx src/renderer/src/styles/statusbar.css tests/e2e/metrics.spec.ts
git commit -m "feat(statusbar): render network/cpu/memory with thresholds"
```

### Task 17: 补全浮层

**Files:**
- Modify: `src/renderer/src/hints/controller.ts`（导出候选视图）、`src/renderer/src/terminal/xterm.ts`（键位转发）、`src/renderer/src/terminal/TerminalView.tsx`
- Create: `src/renderer/src/shell/CompletionPopover.tsx`、`styles/ctxbar.css` 内浮层样式
- Test: `tests/unit/hints-candidates.test.ts` 追加、`tests/e2e/hints.spec.ts`

**Interfaces:**
- Produces: `CandidateView = { text: string; source: 'history'|'path'|'snippet'; ranges: [number, number][] }`；`controller.candidates(): CandidateView[]`；`data-testid="completion-popover"`、`completion-item-<index>`。

- [ ] **Step 1: 写失败测试**

```ts
it('候选视图带命中区间并受上限约束', () => {
  const view = candidateViews({ query: 'git co', limit: 20 })
  expect(view[0].ranges.length).toBeGreaterThan(0)
  expect(view.length).toBeLessThanOrEqual(20)
})
```

```ts
test('浮层展开时 Enter 原样回车、Tab 接受高亮项', async () => {
  await typeInTerminal('git co')
  await expect(page.getByTestId('completion-popover')).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.locator('.xterm-rows')).toContainText('git co') // 命令被执行，未被替换
  await typeInTerminal('git co'); await page.keyboard.press('Tab')
  await expect(page.locator('.xterm-rows')).toContainText('git commit') // 接受候选
})
```

- [ ] **Step 2: 实现视图与浮层**（↑↓ 移高亮、Tab 接受、Esc 关闭、点击接受；浮层展开时虚影隐藏；`keydown` 在 xterm 前拦截，Enter 不拦截）

- [ ] **Step 3: 跑测试** → Run: `pnpm vitest run tests/unit/hints-candidates.test.ts && pnpm test:e2e tests/e2e/hints.spec.ts`，Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add src/renderer/src/hints src/renderer/src/terminal src/renderer/src/shell/CompletionPopover.tsx src/renderer/src/styles tests
git commit -m "feat(hints): completion popover with keyboard navigation"
```

### Task 18: 输入行高亮、水印与收尾

**Files:**
- Modify: `src/renderer/src/terminal/xterm.ts`、`terminal/TerminalView.tsx`、`src/renderer/src/shell/AppShell.tsx`、`styles/terminal.css`
- Test: `tests/e2e/shell.spec.ts` 追加

**Interfaces:**
- Produces: `setActiveLineHighlight(enabled: boolean)`（decoration 跟随光标行）；`data-testid="term-watermark"`；`settings.watermarkEnabled` 开关。

- [ ] **Step 1: 实现输入行高亮**

`terminal.registerDecoration({ marker, rows: 1, backgroundColor: 'rgba(255,255,255,.028)' })`，在输入/换行/提示符变化/焦点变化时更新，失焦移除；不拦截输入、不影响选择。

- [ ] **Step 2: 实现水印与开关**

`<BrandMark />` 绝对定位于终端右下，宽 200px、`opacity: .08`、`pointer-events: none`，随 `watermarkEnabled` 显隐。

- [ ] **Step 3: 键盘与无障碍走查**

Tab 顺序覆盖 rail / ctxbar / files / statusbar；buttons 有 `aria-label`；focus-visible 可见；`prefers-reduced-motion` 下关闭呼吸动画。

- [ ] **Step 4: P3 全量门禁与视觉比对**

Run: `pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e`
Expected: 全绿；把应用截图与 `docs/design/terminal-workbench-16x10@2x.png` 并排比对，差异仅允许「底部无输入卡」

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(terminal): active line highlight, brand watermark and a11y polish"
```

---

## 自检对照（spec → 任务）

- `workbench-shell`：尺寸/折叠/拖拽 T5·T8，品牌与字体 T3，无边框三键 T7。
- `session-rail`：分组与默认值 T1·T5，窄条与工具行 T5·T8，菜单与改名 T5。
- `terminal-context`：上下文栏 T6，分支 T14，输入行高亮 T18，配色 T3。
- `completion-popover`：视图与键位 T17（Enter 语义回归用 `tests/unit/hints-decide-key.test.ts` 锁定）。
- `file-panel`：数据源与树 T12·T13，五操作 T12·T13，git 标记 T14，能力保留 T12·T13。
- `system-metrics`：采样 T15，渲染与阈值 T16。
