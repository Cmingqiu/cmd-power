## Context

输入提示由 `hints/` 下的纯逻辑层（`line-model.ts` 回显对齐、`controller.ts` 状态与候选、`decide-key.ts` 按键决策）和 `terminal/ghost-overlay.ts` 的绝对定位 DOM 虚影组成；`TerminalView.tsx` 把 xterm 的输入/输出、按键与提示层接线，`App.tsx` 为每个标签渲染一个 `TerminalView`，标签自带 `kind: 'ssh' | 'local'`。

当前有三个问题：

1. 候选多于一个时统一按「展开候选浮层」处理，SSH 会话也会弹出浮层并隐藏虚影，但 SSH 终端只需要行内提示。
2. `.hint-ghost` 的行高取自 `term.options.lineHeight`（无单位倍数，默认 `1.2`），xterm 的单元格高度则是 `floor(字体包围盒高度 × lineHeight)`；前者小于后者且虚影顶边直接贴单元格顶边，导致文字在单元格内偏上，看起来不像与输入同一行。
3. `HintsController.input()` 把退格（`\x7f`/`\x08`）等控制字节统一映射成 `{ t: 'control' }`，回显状态机进入 `unknown` 后只有回车能恢复。用户看到提示后按一次退格，后续继续输入也永远不再出现提示。

既有设计 ADR-0004 把「未知态直到下一次回车」作为安全底线（防止在远端改动过行内容后给出错误提示）。本次只对**退格/删除**这一个可预期的行尾编辑打开恢复，其余控制键仍维持未知态。

## Goals / Non-Goals

**Goals:**

- SSH 会话不渲染候选浮层；无论候选多少都只显示行内虚影，多候选时显示排序最前、可前缀延伸的候选。
- SSH 多候选时方向键、Tab 与配置的接受键都透传给远端；唯一候选仍按既有规则接受；本地终端行为不变。
- 行内虚影与输入文字同一行、同字体字号；虚影的颜色与透明度保持现有样式不变。
- 在提示可见（回显已对齐）时按退格或删除，之后继续输入能再次得到提示，无需回车；只记录已被回显的字符这一隐私约束不放松。

**Non-Goals:**

- 不改颜色、主题、透明度或引入新的提示视觉样式。
- 不改本地终端的候选浮层交互（列表、↑↓、Tab 接受、鼠标点击）。
- 不做通用的编辑器按键恢复：方向键移动、Ctrl+U/Ctrl+W、Tab 补全改写、历史搜索（Ctrl+R）等仍按 ADR-0004 进入未知态，直到回车。
- 不改提示来源、候选排序、输入提示开关、历史入库规则。
- 不引入提示符识别、OSC 133 shell 集成或从终端缓冲反推输入行的方案。
- 不把虚影改为 xterm buffer/decoration 渲染。

## Decisions

### D1：SSH 只显示行内提示，用「会话类型 → 控制器策略」表达

- `App.tsx` 给 `TerminalView` 传 `kind={tab.kind}`（`TabKind` 已存在于 `tabs.ts`）。
- `TerminalView` 把 `kind === 'ssh'` 换成 `HintsController` 的新选项 `inlineOnly`（默认 `false`），构造时固定；同时把该值用于展示：
  ```ts
  const open = !inlineOnly && display.candidateCount > 1
  overlay.setText(open ? null : display.ghostText)
  ```
- `HintsController` 在 `inlineOnly` 下：
  - `listOpen` 恒为 `false`，因此 `decide-key.ts` 的方向键、多候选 Tab、接受键都自然走透传路径；`candidates()` 返回空数组，浮层无数据可渲染；
  - `computeDisplay()` 对多候选（`entries.length > 1`）取第一条「可呈现」候选——非重写型且 `text.startsWith(echo.line)`——生成 `ghostText`，`candidateCount` 仍为候选总数；本地模式保持原逻辑（多候选 `ghostText = null`）。
- 唯一候选的接受、Esc 关闭、Enter 不误接受等语义完全沿用既有实现，不在本次分叉。

**为什么这样选**：会话类型是标签的固有属性，不需要新增设置项。策略放进控制器而不是只在 `TerminalView` 隐藏浮层，是因为多候选下虚影文本的生成、`listOpen` 对按键的判定都在控制器里；只改渲染层仍会拦截方向键/Tab，也会得到空的虚影。备选方案是给 SSH 单独写一套提示控制器，但会复制候选生成与回显对齐逻辑，放弃。

### D2：虚影垂直对齐用「行高 = xterm 单元格高度」

根因是两种渲染的垂直度量不一致：xterm 的单元格高度由字体包围盒高度 × `lineHeight` 得出，WebGL 渲染器把字形按 `device.char.top` 在单元格内垂直居中（DOM 渲染器则把行元素 `line-height` 设为单元格高度）；而虚影覆盖层此前把 `line-height` 设成无单位的 `term.options.lineHeight`，行框高度约等于 `字号 × 1.2`，小于单元格高度，又贴单元格顶边，文字自然偏上。

- 在 `ghost-overlay.ts` 的 `render()` 中，量到 `cell.height` 后把虚影元素 `line-height` 设为 `${cell.height}px`，顶边继续对齐所在单元格的顶边；字体族、字号、水平位置算法与 `truncate` 保持不变。
- CSS 只作为默认兜底，不改 `.hint-ghost` 的 `color`、`opacity` 或任何主题令牌；颜色/透明度与现在完全一致。
- 不使用 `dimensions.device.char.top` 等 WebGL 私有字段算偏移：那会把渲染器细节写进定位逻辑，DOM 渲染回退与 WebGL 的行为也会分叉；对齐到 xterm 自己的单元格行高在两种渲染器下都成立。

**验证方式**：e2e 读取 `.hint-ghost` 与 `.xterm-screen` 的几何信息，断言虚影顶边等于光标行顶边、计算行高等于单元格高度（并在 `NO_WEBGL=1` 与默认 WebGL 下各跑一次）；同时保留人工核对。

### D3：退格/删除在已对齐状态下做本地乐观编辑

把「行尾退格/删除」从通用控制事件里拆出来，在 `line-model.ts` 增加 `{ t: 'erase' }` 事件，并保持回显对齐这一隐私底线：

- `HintsController.input()` 中，`\x7f`（Backspace）与 `\x08`（Ctrl+H）映射为 `{ t: 'erase' }`；`\x1b[3~`（Delete 键）在行尾等价于无操作，对行模型不派发事件。字节仍由 `TerminalView` 原样发往远端（controller 只观察，不吞输入）。
- `reduceEcho` 处理 `erase`：
  - 仅当 `mode === 'editing'`、`!submitted`、`pending === ''` 时，从 `line` 末尾去掉一个 Unicode 码点，状态保持 `editing`；
  - 行已空时原样返回；不满足上述条件（存在未回显字符、回车等待回显、或已在未知态）时进入/保持 `unknown`。
- 远端对退格的回显序列（`\b \b`、`\x1b[K` 等因 shell/终端而异）不需要解析：乐观更新后 `pending` 为空，按现有 `output()` 规则「没有待回显字符时输出只是噪声」被忽略。删除同理。
- 乐观编辑只发生在**已对齐**（所有字符都已回显）的行上，因此 `line` 仍然是「全部字符被回显过」的子集，历史入库的隐私不变量不被破坏；密码输入等场景中 `pending` 非空或未知态，退格不会把未回显字符升格进行模型。

**备选方案**：

1. 解析退格回显字节：readline / zsh / fish 与终端类型组合的擦除序列不统一（`\b \b`、`\b\x1b[K`、CSI 序列等），解析器容易在真实环境静默失配。放弃。
2. 未知态后从 xterm buffer 反推当前输入行：需要知道提示符边界（提示符长度、折行、光标位置），等同于重新引入提示符识别，且对全屏/重绘场景不可靠。放弃。
3. 未知态下收到下一次可打印输入就重置为新行：会把行号从「整行」误当成「新输入的后缀」，可能给出错误候选；且会把未回显字符带进历史，违反隐私约束。放弃。

**取舍**：在 `pending` 非空时按退格，或按方向键/Ctrl 键等其它编辑键，仍进入未知态直到回车。这是为了不解析多变的控制回显、也不信任未确认的行内容。用户看到提示（提示显示本身要求已对齐）后按退格/删除，再继续输入，是本次明确覆盖的恢复路径。

### D4：颜色保持不变

`terminal.css` 中 `.hint-ghost` 的 `color: var(--text-dim)`、`opacity: 0.85` 与主题令牌不改；D2 只写行高，不触碰颜色。SSH 与本地共用同一套虚影样式，不按会话类型分叉颜色。

## Risks / Trade-offs

- [按退格后远端行编辑器行为异常（把 DEL 当作别的操作）导致本地行模型与远端分叉] → 只在一行完全对齐时做乐观编辑；后续输入的回显仍逐字校验，其他控制键继续进入未知态；分叉只会在下一次可见控制/回车时暴露，不会影响远端实际输入。
- [未回显字符期间的退格仍使提示沉默到回车] → 明确记为 Non-Goal，并保留现有安全边界；后续如需支持，再单独设计回显流解析。
- [虚影与 WebGL 字形之间仍可能有 1px 以内的度量差] → 以 xterm 的单元格高度与行框对齐为基准，两种渲染器下都做几何断言与人工截图核对；若确有系统性的残余偏移，再在定位计算中按 `cell.height` 内的字形度量补偿，而不是硬编码像素。
- [SSH 多候选不提供列表导航，用户可能想浏览其它候选] → 按需求只显示最佳行内提示，方向键留给远端 shell；该行为由 spec 场景锁定。
- [现有 SSH 多候选浮层的 e2e 用例会失效] → 设计即要求把浮层相关用例迁到本地终端标签执行，SSH 标签改为断言无浮层、行内虚影与透传；避免只删测试。

## Migration Plan

- 无持久化数据/设置结构变更，无需迁移脚本。
- 改动集中在渲染层：`App.tsx`、`terminal/TerminalView.tsx`、`hints/controller.ts`、`hints/line-model.ts`、`terminal/ghost-overlay.ts`（CSS 仅确认不动颜色）。`HintsController` 的 `inlineOnly` 默认 `false`，未传参的调用与现有单测保持原行为。
- 回滚：单次提交可整体 revert；无数据残留。
- 测试顺序：先补 `line-model` 与 `controller` 单测（退格恢复、SSH `inlineOnly` 多候选虚影/按键透传），再更新 e2e（本地浮层用例迁移、SSH 行内用例、虚影几何断言），最后跑 `pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm test:e2e`。

## Open Questions

- SSH 多候选是否需要键盘循环切换最佳候选（如 Alt+↓）？当前按需求只显示最佳候选、方向键透传远端；若后续需要可在此控制器上扩展，不影响本次结构。
- 除退格/删除外，是否需要支持 Ctrl+W 等其它行编辑键的提示恢复？本次不覆盖。
