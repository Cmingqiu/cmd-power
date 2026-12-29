# 文件面板多选与批量删除

| 项 | 值 |
|---|---|
| 日期 | 2026-12-29 |
| 规模 | N（新增选择模型与批量删除流程，改 14 个受版本管理文件） |
| 改动文件 | 新增 `src/renderer/src/files/selection.ts`、`tests/unit/file-selection.test.ts`、`tests/e2e/files-multi-select.spec.ts`、`tests/e2e/files-multi-select-remote.spec.ts`；修改 `src/renderer/src/files/{FilesPane,TreeView,SearchResults,path}.tsx`/`.ts`、`src/renderer/src/dialogs.tsx`、`src/renderer/src/styles/files.css`、`README.md`、`GLOSSARY.md`、`openspec/specs/{file-panel,remote-file-panel}/spec.md` |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`pnpm test`（777 passed）、`pnpm exec electron-vite build`、文件面板相关 Playwright e2e（见下）；未覆盖：真实 POSIX/SSH 主机与非 Windows 平台实机、大选择集性能与确认清单虚拟化 |

## 改了什么

本地与 SSH 文件面板的目录树现在支持多选：`Ctrl+单击` 切换选中，`Shift+单击` 按锚点连选可见范围，普通单击回到单选（目录普通单击仍展开/折叠）；选中多于 1 项时可右键批量删除，确认框逐条列出归一后的目标完整路径，按树序逐目标永久删除，某个目标失败不阻塞其余目标，完成后提示成功/失败数量及失败路径，选择只保留仍存在的失败目标为选中。选择在折叠、隐藏文件开关、搜索时保留，切换数据源清空，刷新只校准确认不存在的条目，重命名跟随新路径。单选行为与文案保持不变。

## 影响面

- 直接使用方：`FilesPane.tsx:610` 的 `removeSelection` 接管原 `removeTarget`；菜单在 `FilesPane.tsx:750-756` 按选中数量切换「删除」/「删除 N 项」；`TreeView.tsx:177` 把修饰键归类为 `single / toggle / range`；`SearchResults.tsx:23` 用 `selectedPaths` 保持搜索视图的选中高亮。
- 共享组件：`dialogs.tsx:365` 的 `ConfirmDialog` 增加可选 `children`；既有调用方 `App.tsx:739` 与 `KnownHostsDialog.tsx:71` 不传，行为不变。
- 路径 helper：`path.ts:50` 的 `isAtOrUnder` 增加可选 `root`，按根类型选分隔符，避免 POSIX 文件名中的反斜杠被当作分隔符；`FilesPane.tsx:665` 与 `selection.ts:96` 的归一使用它。
- 主进程/桥接：未改 `src/main`、`src/preload`、`src/shared`；批量删除逐个复用既有 `FileSource.remove(path, 'dir' | 'file')`，递归与失败即停语义仍在主进程。
- 间接影响：无其他调用 `selection.ts` 的模块；`files.css` 新增两个选择器（`:413`、`:422`）和 `.files__error` 的 `white-space: pre-line`（`:144`）。

## 实现核心

1. **选择是带锚点的路径集合，而不是一个 `selectedPath`。** `selection.ts:8-16` 定义 `FileSelection { entries: Map<path, TreeEntry>; anchor? }` 与 `SelectGesture`；`applySelectGesture`（`:31`）实现普通单击单选、Ctrl 增减并更新锚点、Shift 用「锚点→目标」的可见行序切片替换整个选择；锚点不在可见行中时退化为普通单击并在 `FilesPane.tsx:987` 补做目录展开。折叠/隐藏/搜索只改视图，不改集合；`selectionToken !== token`（`FilesPane.tsx:167`）时才清空，晚到的旧删除收尾由 `guard.isCurrent(activeToken)`（`:658`）挡住，不能改写新一代的选择/展开/缓存。
2. **归一与计数只有一处。** `loadedEntries`（`FilesPane.tsx:372`）按已加载树先序取全部条目，**不按 expanded/showHidden 过滤**，所以折叠与隐藏的已选项不会漏。`normalizeDeleteTargets`（`selection.ts:96`）按树序输出、跳过被其他已选目录覆盖的后代，目录自身不覆盖自己；菜单、确认框标题、进行中 `i/N` 全用同一份 `targets.length`（`FilesPane.tsx:388`、`:938`），选择集合本身不被改写。路径祖先判断用根感知的 `isAtOrUnder`（`path.ts:50`），Windows/POSIX 各自只认自己的分隔符。
3. **目标间不连坐，收尾统一收敛。** `removeSelection`（`FilesPane.tsx:610`）对批量目标逐个 `await source.remove`：失败只 `push` 到 `failures` 并继续后续目标；跳过后在提示区写「已删除 X 项，Y 项删除失败」并逐行写失败目标、错误文案、实际路径。`finally`（`:654` 起）只在令牌仍当前时清理 `expanded`/`dirs`/选择；批量随后 `reloadTree(parents)` 用 `present/read` 判断失败目标是否仍存在（`:687`），最后**把选择收敛为仍存在的失败目标**——全部成功时即使删除期间又点了别的行，结果也是空选择；锚点若在幸存目标里则保留。
4. **确认框与进行中共享同一套口径。** `ConfirmDialog` 的 `children`（`dialogs.tsx:370`、`:391`）承载完整路径清单 `<ul>`（`FilesPane.tsx:1153`）与目录/不可撤销说明，清单限高可滚动（`files.css:422`）；选择集合只有 1 项时仍用原有「删除目录/删除文件」标题、文案与成功/失败提示。批量进行中 `files-deleting` 显示「正在删除 i/N：当前目标完整路径…」（`FilesPane.tsx:938`），`removing !== null` 继续驱动新建/重命名/删除/上传/拖入禁用。
5. **多选下的单目标操作保持可达。** 选中多于 1 项时重命名与下载禁用（`FilesPane.tsx:718` 起的 `menuItems` 与状态条禁用），新建文件/目录、上传仍可用；无右键命中项时落点按锚点在选择集合里的条目解析（`FilesPane.tsx:397-402`），隐藏/折叠锚点也落到它的父目录而不是根。单选仍以选中项定落点（`d556b00`）。

## 架构

```mermaid
flowchart LR
  TV["TreeView.tsx<br/>onSelect(gesture) / aria-multiselectable"] -->|"single / toggle / range"| FP["FilesPane.tsx<br/>selection 状态与生命周期"]
  FP --> SR["SearchResults.tsx<br/>selectedPaths 选中高亮"]
  FP --> SEL["selection.ts（新增）<br/>applySelectGesture / normalizeDeleteTargets"]
  FP --> PATH["path.ts<br/>isAtOrUnder(root 可选)"]
  FP --> DLG["dialogs.tsx<br/>ConfirmDialog.children"]
  FP --> CSS["styles/files.css<br/>files__selection-count / files__delete-paths"]
  FP -.->|"source.remove [未改]"| SRC["source.ts / main IPC [未改]"]
```

## 流程

```mermaid
flowchart TD
  A["TreeView.tsx 行点击<br/>single / toggle / range"] --> B["selection.ts<br/>applySelectGesture"]
  C["FilesPane.tsx menuItems<br/>右键已选 / 未选 / 空白"] --> D{"selection.entries.size > 1 ?"}
  D -- 否 --> E["RemoveRequest single<br/>既有确认与清理"]
  D -- 是 --> F["selection.ts<br/>normalizeDeleteTargets → ConfirmDialog"]
  F --> G["FilesPane.tsx removeSelection<br/>按树序逐目标 source.remove"]
  G --> H{"本目标成功？"}
  H -- 是 --> I["removed += 1"]
  H -- 否 --> J["记录 failure<br/>继续下一目标"]
  I --> K{"还有目标？"}
  J --> K
  K -- 是 --> G
  K -- 否 --> L["finally（令牌仍当前时）<br/>清缓存 / 选择 → reloadTree(parents)"]
  L --> M["仅仍存在的失败目标留选中<br/>成功 / 部分失败提示"]
```

```mermaid
sequenceDiagram
  participant UI as FilesPane.tsx removeSelection
  participant SEL as selection.ts normalizeDeleteTargets
  participant SRC as FileSource.remove [未改]
  participant MAIN as main/ipc.ts + fs/remove.ts [未改]
  UI->>SEL: 按 loadedEntries 先序归一选择集合
  SEL-->>UI: targets（被已选目录覆盖的后代只计一次）
  UI->>UI: ConfirmDialog 列 targets（dialogs.tsx children）
  loop targets 按树序
    UI->>UI: setRemoving({current,index,total})，锁定修改入口
    UI->>SRC: remove(path, dir | file)
    SRC->>MAIN: fsRemove / localFsRemove
    alt 成功
      MAIN-->>UI: ok（removed += 1）
    else 失败
      MAIN-->>UI: ok=false + 稳定错误码 + 实际路径
      UI->>UI: failures.push，继续下一目标
    end
  end
  Note over UI: finally：仍有当前令牌才清 expanded/dirs/selection
  UI->>MAIN: reloadTree(parents) 读取受影响父目录
  MAIN-->>UI: present / read
  UI->>UI: 仅仍存在的失败目标入选；setActionNotice / setActionError
```

## 风险与未验证项

- **只在 Windows 实机验证**；远端用测试 SFTP `VirtualFs`（含 `readOnlyPrefixes` 部分失败）与本地真实文件系统，不覆盖真实 SSH 服务器、真实 POSIX 主机上的权限/链接错误文案差异。
- **批量删除期间切换数据源**：e2e 覆盖了「隐藏态换代清空选择」「单目标删除进行中切本地再切回，旧一代失败收尾不清新一代已展开目录」；批量目标进行中换源由同一 `guard.isCurrent(activeToken)` 分支保护但无独立 e2e；父目录重读失败仍保留选中只有 `pruneMissingSelected` 单测，无 UI 集成用例。
- **大选择集**：`normalizeDeleteTargets` 对每个已选项遍历所有已选目录，最坏 O(n²) 且随选择变化同步重算；确认清单完整渲染 `<li>` 未虚拟化；大量失败时 `.files__error` 多行无高度上限。常规规模未观察到问题，但未压测。
- **已知小债务**：Shift 退化的可见性判断在 `selection.ts` 与 `FilesPane.tsx:987` 各算一次（当前用同一个 `visibleAnchorEntry`/可见性口径，测试覆盖了可见与隐藏锚点）；`parentOf` 对 POSIX 文件名中反斜杠的既有假设未在本改动内扩展修复。
- **测试缺口**：上传/拖入在删除中的禁用只回归头部新建按钮；隐藏/折叠状态下执行批量删除的 UI 集成、Tab/Enter/Space 回归、目录内部深层失败路径、失败后锚点续选未单独 e2e；主进程 TOCTOU 与链接语义沿用既有递归删除的已知风险。
- **两处长时合并运行偶发**：最终 20 个 spec 合跑有 2 条失败——`theme-files-tools.spec.ts:207` 在折叠窄条 expand 按钮 hover 背景处超时（此前一轮还曾在 `switchTheme` 报 Target page, context or browser has been closed），`hints.spec.ts:459` 本地终端多候选浮层未出现；`theme-files-tools.spec.ts` 整个文件重跑 4 passed（18.7s，单独该条亦 1 passed），`hints.spec.ts` 整个文件重跑 7 passed（53.2s）。两处均不涉及本次改动的文件面板逻辑，但未再次跑完整 20 spec 以取得全绿。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm exec tsc --noEmit` | exit 0 |
| `pnpm exec eslint .` | exit 0 |
| `pnpm test` | 64 files / 777 passed（含 `tests/unit/file-selection.test.ts` 17 条） |
| `pnpm exec electron-vite build` | main / preload / renderer 构建成功 |
| 新增单测红灯→绿灯 | 初版 `file-selection` 模块缺失红灯 → 16 passed；审查修复新增 POSIX 反斜杠用例红灯（兄弟 `/r/a\b` 被误过滤）→ 17 passed |
| 新增本地 e2e 红灯→绿灯 | `files-multi-select.spec.ts` 首轮 aria-multiselectable 失败；批量测试首轮菜单文案仍为「删除」失败；审查修复新增隐藏锚点新建落点、删除中点选两条断言红灯 → 修复后全绿 |
| 新增远端 e2e 红灯→绿灯 | 首版部分失败批量 1 passed；审查修复新增「删除中切换数据源再切回保留已展开目录」断言红灯 → 修复后通过 |
| `pnpm exec playwright test tests/e2e/files-multi-select.spec.ts tests/e2e/files-multi-select-remote.spec.ts` | 3 passed（19.2s，审查修复后） |
| 文件面板相关 e2e 回归（20 个 spec，最终构建） | 合跑：56 passed / 2 failed / 3 skipped（5.4m）；2 条失败为 `theme-files-tools.spec.ts:207`（折叠窄条按钮 hover 背景超时）与 `hints.spec.ts:459`（本地终端多候选浮层未出现）；整文件重跑 `theme-files-tools.spec.ts` 4 passed、`hints.spec.ts` 7 passed，均为本次改动之外的长时合并运行偶发，未复现 |
| 独立审查 | 一轮只读审查：Critical 0；Important 3（删除中改选择的最终收敛、隐藏锚点批量落点、旧令牌收尾污染新一代）+ 复审重定级的 POSIX 反斜杠归一只漏删；已全部补失败测试并修复。Minor 项（O(n²)、清单未虚拟化、退化逻辑重复、测试缺口）记录为已知债务 |
