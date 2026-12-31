# 设置自动更新改用统一 Switch 组件

| 项 | 值 |
|---|---|
| 日期 | 2026-12-31 |
| 规模 | M |
| 改动文件 | 新增 `src/renderer/src/components/Switch.tsx`、`src/renderer/src/styles/switch.css`；修改 `src/renderer/src/SettingsDialog.tsx`、`src/renderer/src/main.tsx`、`src/renderer/src/styles/dialogs.css`、`tests/e2e/settings-about.spec.ts` |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`pnpm exec vitest run --maxWorkers=4`（777）、`pnpm exec electron-vite build`、设置与更新相关 e2e（16 passed）；实拍深色/浅色与默认/大号尺寸。未覆盖：中号尺寸单独截图（e2e 已覆盖三档视口与无溢出） |

## 改了什么

设置 →「关于CmdPower」里的「自动更新」从原生 checkbox 换成滑动式 switch。新增通用受控 `Switch` 组件供后续设置项复用；自动更新的取值、落盘、重开与重启保持逻辑保持不变，其它设置页的 checkbox 未改。

## 影响面

- 新组件：`Switch.tsx:10` 输出 `<button role="switch" aria-checked>`，props 为 `label / checked / onChange(checked) / disabled? / testId?`，不依赖设置类型或 IPC。
- 设置页：`SettingsDialog.tsx:489` 用 `Switch` 替换自动更新 checkbox，`onChange` 仍调用 `props.onChange({ autoUpdate })`。
- 样式隔离：`dialogs.css:300` 起的弹框通用按钮选择器统一加 `:not(.switch)`，避免把按钮高度、边框和 hover 背景套到开关上；开关自身样式集中在 `styles/switch.css`，由 `main.tsx:15` 引入。
- 测试：`tests/e2e/settings-about.spec.ts:54` 改为按 `role=switch` 定位，并确认关于页不再有 checkbox；原有落盘、重开、重启断言保留。
- 其它设置项与更新状态机：未改。

## 实现核心

1. **语义交给原生 button，状态由调用方持有。** `Switch.tsx:10` 是纯受控组件，点击只回传 `!checked`；`aria-checked` 唯一决定轨道和滑块位置。按钮原生支持 Space/Enter 和焦点环，不需要额外的键盘监听。
2. **轨道与滑块全部随现有尺寸令牌缩放。** `switch.css:39` 以 `--ui-scale` 算出轨道与滑块尺寸，`switch.css:77` 用同一组变量计算滑块位移；小/中/大档分别对应 36/41/47px 轨道宽，视觉与 `--ui-text-12-5`、34px 控件最小高对齐。
3. **主题色只用既有令牌。** 关闭轨道用 `--ink-4`，开启轨道用 `--accent`、悬停用 `--accent-l`，滑块用 `--on-accent`；深浅主题无需分支。`prefers-reduced-motion` 下关闭轨道与滑块过渡。

## 流程

```mermaid
flowchart LR
  UI["SettingsDialog.tsx<br/>自动更新 <Switch />"] -->|"onChange(!checked)"| State["props.onChange({ autoUpdate }) [未改]"]
  State -.-> IPC["settings IPC 与落盘 [未改]"]
  IPC -.->|"settings.autoUpdate 回流"| UI
  UI --> Switch["components/Switch.tsx<br/>role=switch / aria-checked / 点击取反"]
  Switch --> CSS["styles/switch.css<br/>track / thumb 随 aria-checked 变化"]
  CSS --> Tokens["tokens.css<br/>--ui-scale / --accent / --ink-4 [未改]"]
```

## 风险与未验证项

- 组件目前只在关于页自动更新使用一次；其它设置项 checkbox 按需求未替换，后续可逐项迁移。
- 实拍覆盖深色默认开启/关闭、浅色默认开启、浅色大号开启；中号未单独截图，但 e2e 在深浅主题 × 三档尺寸下验证了开关在视口内且面板无横向溢出。
- 未为 `disabled` 分支添加专门 e2e；样式与属性已实现，当前设置页没有禁用自动更新的业务场景。

## 验证证据

| 命令 / 检查 | 结果 |
|---|---|
| `pnpm typecheck` | 通过 |
| `pnpm lint` | 通过 |
| `pnpm exec vitest run --maxWorkers=4` | 通过（64 文件，777 tests） |
| `pnpm exec electron-vite build` | 通过（主进程、preload、渲染端） |
| `pnpm exec playwright test tests/e2e/settings-about.spec.ts tests/e2e/updates-check.spec.ts tests/e2e/updates-install.spec.ts tests/e2e/updates-pending.spec.ts` | 通过（16 passed） |
| 实际截图（深色默认开启/关闭、浅色默认开启、浅色大号开启） | 开关可见、状态可区分、不溢出；大号实测轨道 47×26px，按钮区域 121×44px |
