# 「关于CmdPower」设置分类与自动更新开关

| 项 | 值 |
|---|---|
| 日期 | 2026-12-23 |
| 规模 | M（跨 6 个源码文件与 3 个测试文件；无新依赖、无新 IPC 通道、不接更新引擎） |
| 改动文件 | 修改：`src/shared/ipc.ts`、`src/main/store/settings.ts`、`src/main/ipc.ts`、`src/preload/index.ts`、`src/renderer/src/SettingsDialog.tsx`、`src/renderer/src/styles/dialogs.css`、`tests/unit/settings-store.test.ts`、`tests/e2e/settings-nav.spec.ts`；新增：`tests/e2e/settings-about.spec.ts` |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`pnpm test`（47 files / 614 tests）、`tests/e2e/settings-about.spec.ts`（`--repeat-each=3`，6 passed）、`tests/e2e/settings-nav.spec.ts`（1 passed）；未覆盖：除 1280×800 默认窗口外的其他视口、全量 E2E、真实更新引擎 |

## 改了什么

`AppSettings` 新增 `autoUpdate: boolean`，默认 `true`；设置文件缺字段或给非布尔值时读取回落 `true`，显式写入的 `false` 会落盘并在重启后保留。设置分类末尾新增独立 tab「关于CmdPower」，展示应用名称、当前版本与可访问的「自动更新」checkbox；切换走既有 `props.onChange` → `updateSettings` 串行写入链。面板不包含更新状态、检查更新按钮、外链、反馈或第三方许可。

## 影响面

- 设置契约：`AppSettings.autoUpdate`（`src/shared/ipc.ts:342`）与 `DEFAULT_APP_SETTINGS.autoUpdate = true`（`src/shared/ipc.ts:382`）。
- 归一化：`normalizeSettings` 用既有 `bool()` 只接受布尔值，缺失/脏值回落 `DEFAULT_SETTINGS.autoUpdate`（`src/main/store/settings.ts:114`）；`SettingsStore.update` 原样合并后写盘。
- 应用信息：`IPC.appInfo` 返回值新增 `name: app.getName()`（`src/main/ipc.ts:405-413`），`AppInfo` 类型同步增加 `name`（`src/preload/index.ts:46-51`）；版本仍取 `app.getVersion()`，渲染层不写死。
- 设置界面：`SettingsCategory` 与 `SETTINGS_CATEGORIES` 增加 `about`（`src/renderer/src/SettingsDialog.tsx:9-16`），`tabRefs` 覆盖新 tab，因此既有上下键/Home/End 环绕逻辑直接覆盖；`aboutSection`（`:431-456`）通过 `api.appInfo()`（`:76-86`）读取名称与版本，`onChange` 仍由 `App.tsx:663` 传入的 `updateSettings` 处理，没有新增状态库或 IPC。
- 样式：`dialogs.css:753-788` 新增 `.about-info*`，仅复用现有 `--line` / `--bg-inset` / `--r-ctl` / `--ui-text-*` 令牌；未改公共组件或其它分类。
- 不受影响：更新引擎、发布配置、依赖均未改；默认分类、草稿提交、固定头部与滚动容器未改。

## 实现核心

1. **默认值只在共享契约定义一次**：主进程归一化与渲染层默认值共用 `DEFAULT_APP_SETTINGS`，避免两处漂移（`src/shared/ipc.ts:382`、`src/main/store/settings.ts:114`）。
2. **名称与版本来自同一既有能力**：扩展 `app:info` 返回值补上 `name`，`SettingsDialog` 挂载时请求一次；加载中或失败显示 `—`，不阻塞设置分类交互（`src/main/ipc.ts:405`、`src/renderer/src/SettingsDialog.tsx:76`）。
3. **新分类沿用既有导航与写入链**：新 tab 只加进 `SETTINGS_CATEGORIES` 末尾与 `tabRefs`，End 自然落到它；checkbox 是受控输入，写入完成经 App 的 `setSettings` 回流（`src/renderer/src/SettingsDialog.tsx:447-452`）。

## 流程

```mermaid
flowchart LR
  Tab["SettingsDialog.tsx：关于CmdPower tab"] --> Info["api.appInfo()"]
  Info -.->|未改通道 app:info| Handler["main/ipc.ts：appInfo（新增 name）"]
  Tab --> Toggle["SettingsDialog.tsx：自动更新 checkbox"]
  Toggle -->|props.onChange autoUpdate| App["App.tsx：updateSettings（未改）"]
  App -.->|未改通道 settings:update| Ipc["main/ipc.ts：settingsUpdate（未改）"]
  Ipc -.-> Store["main/store/settings.ts：SettingsStore.update / normalizeSettings（新增 autoUpdate 校验）"]
  Store --> Json["settings.json：autoUpdate"]
  Store --> State["App.tsx：setSettings（未改）"]
  State --> Toggle
```

## 风险与未验证项

- 自动更新开关本票只持久化偏好，不触发真实更新引擎；真实检查/下载/安装由后续票接入。
- E2E 只验证默认 1280×800 窗口下深/浅主题 × 小/中/大三档的 About 面板无横向溢出与控件可见，未扫其它窗口尺寸。
- 未跑全量 E2E 套件与打包；仅跑相关 E2E、全量单测、typecheck、lint。
- `settings.json` 的 `autoUpdate` 只接受严格布尔值，字符串 `"false"` 等脏值按默认 `true` 处理（有单测覆盖）。

## 验证证据

| 命令 / 检查 | 结果 |
|---|---|
| `pnpm install --frozen-lockfile` | 通过（依赖来自锁文件，worktree 初始无 node_modules） |
| `pnpm exec vitest run tests/unit/settings-store.test.ts`（实现前） | 12 passed（基线） |
| `pnpm exec vitest run tests/unit/settings-store.test.ts -t "自动更新默认开启"`（实现前） | 失败：`expected undefined to be true`（先红） |
| `pnpm exec playwright test tests/e2e/settings-nav.spec.ts`（实现前） | 失败：tab 列表缺「关于CmdPower」（先红） |
| `pnpm exec playwright test tests/e2e/settings-about.spec.ts`（实现前） | 2 failed：找不到应用名称/版本/开关（先红） |
| `pnpm typecheck` | 通过，无输出 |
| `pnpm lint` | 通过，无错误 |
| `pnpm test` | 通过：47 files / 614 tests；stderr 仍打印既有 node-pty `AttachConsole failed` 噪声 |
| `pnpm exec electron-vite build` + `pnpm exec playwright test tests/e2e/settings-about.spec.ts tests/e2e/settings-nav.spec.ts` | 首轮 2 passed / 1 failed：新增的重启后 `checkbox.check()` 撞上既有受控 checkbox 的 IPC 回流竞态；改为与 `hints.spec.ts` 一致的 `click()` 后重跑全过 |
| `pnpm exec playwright test tests/e2e/settings-about.spec.ts --repeat-each=3` | 通过：6 passed（含默认开、关闭落盘、重开与重启保持、重新开启落盘、名称/版本可见、无禁止入口、深/浅主题 × 三档不溢出） |
| `pnpm exec playwright test tests/e2e/settings-nav.spec.ts` | 通过：1 passed（tab 顺序、End 落到「关于CmdPower」、环绕键与既有草稿/固定头部行为） |
| 截图人工核对 | `.scratch` 外临时截图（未入库）：深色 About 面板与现有设置布局一致，无裁切 |
