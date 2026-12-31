# 统一下拉框 Select 组件与视觉精修

| 项 | 值 |
|---|---|
| 日期 | 2026-12-31 |
| 规模 | N（新增通用受控选择控件，替换设置与主机表单全部 7 处原生 select，并迁移相关 e2e） |
| 改动文件 | 新增 `src/renderer/src/components/Select.tsx`、`src/renderer/src/styles/select.css`、`tests/helpers/select.ts`；修改 `SettingsDialog.tsx`、`dialogs.tsx`、`main.tsx`、`styles/dialogs.css`、`helpers/theme-harness.ts` 及 11 个 e2e spec |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`pnpm exec vitest run --maxWorkers=4`（777）、`pnpm exec electron-vite build`、受影响 e2e 与主题相关 e2e；实拍深浅主题/大号尺寸并用脚本走键盘路径。未覆盖：首字母检索、虚拟滚动、中文输入法组合态 |

## 改了什么

仓库原先没有统一的下拉组件，7 处全部是原生 `<select>`。现在新增可复用、受控的 `Select`，并替换：

- 设置 → 输入提示：接受键、按主机清空
- 设置 → 外观：光标样式、应用主题、粘贴换行策略
- 设置 → 初始化命令：初始化命令主机
- 主机管理：认证方式

触发器和浮层改为更精致的视觉：10px 圆角触发器、12px 圆角浮层、选中项勾号、悬停/激活底色、箭头旋转与 140ms 展开动画；行为、取值和设置落盘逻辑不变。

## 影响面

- 通用组件：`Select.tsx:62` 是纯受控组件，props 为 `value / options / onChange(value) / label? / ariaLabel? / disabled? / testId?`，不依赖设置或 IPC。`SelectOption` 支持 `disabled`。
- 设置页接入：`SettingsDialog.tsx:189`、`:229`、`:295`、`:301`、`:345`、`:401`；`dialogs.tsx:195` 的认证方式。
- 样式：`main.tsx:16` 引入 `select.css`；`dialogs.css` 删除原生 select 规则，并把弹框通用按钮的排除条件统一收进 `:where(...)`，保持原有优先级，避免覆盖主按钮、选中标签和主机列表按钮。
- 测试：新增 `tests/helpers/select.ts` 的 `chooseOption`，通过真实点击/选项路径选择；`theme-harness.ts` 与 11 个依赖原生 `selectOption` / `toHaveValue` 的 e2e 同步迁移。
- 业务状态机、设置 schema、IPC：未改。

## 实现核心

1. **统一语义与焦点模型。** `Select.tsx:214` 的触发器是 `role="combobox"`，带 `aria-expanded / aria-controls / aria-activedescendant / aria-labelledby`；焦点始终留在触发器，`Select.tsx:180` 起处理方向键、Home/End、Enter/Space，Tab 收起并继续移动焦点。浮层是 `role="listbox"` + `role="option"`，选项勾选与高亮由 `aria-selected` 和 active class 表达。
2. **浮层不被弹框裁切，并能自动翻转。** `Select.tsx:82` 根据触发器视口矩形计算位置，内容不够放时自动向上展开，宽度跟随触发器并受视口限制，超过最大高度才滚动；`:236` 通过 portal 挂到 `body`，滚动/缩放时重新定位。
3. **Esc 只收下拉，不关弹框。** `Select.tsx:111` 在打开时用 window 捕获阶段拦截 Esc；`DialogShell` 用 document 捕获阶段关弹框，因此下拉优先消费，弹框保持打开。外部 pointerdown 收起下拉，点击另一个下拉不会互相关闭失败。
4. **视觉动作集中在一个控件。** `select.css:21` 的触发器 10px 圆角、`select.css:104` 的浮层 12px 圆角与玻璃描边；`:135` 的 `select-menu-in` 做 140ms 的位移/缩放/淡入，`:99` 的箭头在展开时旋转 180°，选项 8px 圆角、选中项加勾号与强调色。`prefers-reduced-motion` 关闭这些过渡与动画。
5. **尺寸与主题沿用既有令牌。** 触发器高度、选项高度随 `--ui-scale`，颜色只用 `--bg-field / --ink-* / --accent* / --selected-*`，深浅主题无需分支；主机表单与设置行分别用 `select.css:203`、`:208` 保持原布局占位。

## 架构

```mermaid
flowchart LR
  Settings["SettingsDialog.tsx<br/>6 个 Select 接入"] --> Select["components/Select.tsx<br/>受控 value/onChange"]
  Hosts["dialogs.tsx<br/>认证方式 Select"] --> Select
  Select --> Trigger["button role=combobox<br/>键盘与焦点"]
  Select --> Portal["createPortal(listbox)<br/>定位/翻转/外部点击/Esc"]
  Select --> CSS["styles/select.css<br/>圆角/动画/选项态"]
  CSS --> Tokens["tokens.css<br/>深浅主题与 --ui-scale（未改）"]
  TestHelper["tests/helpers/select.ts<br/>chooseOption"] -.->|"真实点击流程"| Trigger
```

## 流程

```mermaid
flowchart TD
  A["点击触发器 / Space / Enter"] --> B{"当前已展开？"}
  B -- 否 --> C["openMenu()<br/>选中项或首个可用项为 active"]
  C --> D["useLayoutEffect → reposition()<br/>portal 挂到 body"]
  B -- 是 --> E["closeMenu()"]
  D --> F["方向键 / Home / End<br/>更新 activeIndex 并滚入可视"]
  F --> G{"Enter / Space / 点击选项"}
  G -- 提交 --> H["commit(value)<br/>onChange → 收起 → 触发器聚焦"]
  H --> I["父组件写入设置（未改）"]
  D --> J["Esc：window 捕获阶段收起<br/>弹框保持打开"]
  D --> K["外部 pointerdown / Tab：收起"]
```

## 风险与未验证项

- 自定义列表目前没有首字母检索、虚拟滚动和输入法组合态处理；当前 7 处选项都很少，支持 `aria-disabled`，足够覆盖现有设置与主机表单。
- 动画只做展开入场、箭头旋转、选项悬停/激活与触发器按压；关闭时立即卸载，没有退出动画。
- e2e 中 `theme-overlays` 的选中标签颜色采样与 `updates-safety` 的 Esc 用例在长串行运行中各偶发失败一次，单独重跑均通过；判定为时序/焦点偶发，不涉及下拉组件路径，未改动这两个测试。
- 未逐个截图主机表单下拉与其他 5 处外观下拉；实拍覆盖设置外观的主题下拉（深浅、默认/大号）和输入提示的接受键下拉，键盘脚本覆盖主题下拉。

## 验证证据

| 命令 / 检查 | 结果 |
|---|---|
| `pnpm typecheck` | 通过 |
| `pnpm lint` | 通过 |
| `pnpm exec vitest run --maxWorkers=4` | 通过（64 文件，777 tests） |
| `pnpm exec electron-vite build` | 通过 |
| 11 个受影响 e2e（host-form、settings-about、terminal、theme-overlays、theme-startup、theme、tree-guides、updates-*、real-target） | 36 passed，3 skipped（无真实目标）；`theme-overlays` Esc 时序失败与 `updates-safety` Esc 失败单独重跑均通过；修复优先级后 `theme-overlays` 4/4 通过 |
| 其余使用 `selectTheme` 的 5 个主题/预览 e2e | 通过（25 passed） |
| 截图与脚本测量 | 深色展开、浅色展开、浅色大号展开均不溢出；浮层 12px 圆角，动画名 `select-menu-in`、时长 0.14s；大号触发器 261×44px，箭头 16px |
| 键盘脚本 | Space 打开、ArrowDown 移动 active、Space 提交；Enter 打开、End 移动、Tab 收起；Esc 收起下拉且设置弹框仍可见 |
