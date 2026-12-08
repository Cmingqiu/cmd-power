# 添加主机「点了没反应」：失败原因就地显示

| 项 | 值 |
|---|---|
| 日期 | 2026-12-08 |
| 规模 | M |
| 改动文件 | `src/renderer/src/dialogs.tsx`（修改）、`src/renderer/src/App.tsx`（修改）、`src/renderer/src/styles.css`（修改）、`tests/e2e/host-form.spec.ts`（新增） |
| 验证 | 已通过：`npx playwright test`（15 passed / 4 skipped）、`npx vitest run`（265 passed）、`npx tsc --noEmit`、`npx eslint .` |

## 改了什么

点「添加主机」不再出现「什么都没发生」：必填项缺失当场提示；主进程拒绝时把原因显示在弹窗内（`role="alert"`），而不是只写进被全屏遮罩盖住的全局错误条。

## 影响面

- 直接调用方：`src/renderer/src/App.tsx:459` 渲染 `HostsDialog`，传入的 `onAdd`/`onRemove`/`onRename`（`App.tsx:313`、`:321`、`:329`）不再吞异常，失败上抛给弹窗。
- 间接影响：`App.tsx:89` 的 `refreshHosts` 改为直接 `setHosts(await api.listHosts())`；它只被上述三个回调使用（grep `refreshHosts` 仅命中这四处）。
- 未确认的调用方：`describeFailure` 新增引用点 `dialogs.tsx:3`，原有引用点（`App.tsx` 多处、`FilePanel` 之外）行为未改，`tests/unit/error-text.test.ts` 仍通过。

## 实现核心

1. **失败必须落在用户视线内**：`.dialog-backdrop` 是 `position: fixed; inset: 0; z-index: 10`（`styles.css:441`），全局 `.banner`（无 z-index）必然被遮住。因此错误改由弹窗自身持有：`dialogs.tsx:26` 的 `failure` 状态 + `dialogs.tsx:204` 的 `.host-form__error`。
2. **不再静默 return**：原来 `if (!host.trim() || !username.trim()) return` 直接返回；现在给出「请填写地址和用户」（`dialogs.tsx:42`），并补上私钥模式空路径的「请填写私钥路径」（`dialogs.tsx:46`）——这条输入以前会穿透到主进程 `E_BAD_INPUT`，而错误被遮罩盖住。
3. **删除/重命名同理**：`run()`（`dialogs.tsx:29`）统一捕获并回填 `failure`；重命名只有在保存成功时才退出编辑态。
4. **提示与输入同步**：表单 `onInput`（`dialogs.tsx:148`）收起上一条提示，避免「已经改了字段、提示还停在旧原因」。

## 流程

```mermaid
flowchart LR
  click[点击 添加主机] --> submit[dialogs HostsDialog.submit]
  submit -->|缺地址/用户/私钥路径| failstate[dialogs failure 状态]
  submit --> addHost[App.addHost]
  addHost --> apiAdd[api.addHost 未改]
  apiAdd --> ipcAdd[ipc hosts:add 未改]
  ipcAdd --> storeAdd[HostsStore.add 未改]
  ipcAdd -.->|E_BAD_INPUT/E_KEYCHAIN| describe[error-text.describeFailure 未改]
  storeAdd -.->|成功| refresh[App.refreshHosts]
  describe --> failstate
  failstate --> render[styles .host-form__error 渲染]
  refresh --> render2[主机列表刷新 未改]
```

## 风险与未验证项

- 全局错误条被弹窗遮罩盖住的问题**未修**（`styles.css:441` 与 `.banner` 的层叠关系）。其它在弹窗内触发的全局错误（如 `SettingsDialog` 的保存失败）仍不可见；本次只把「主机弹窗」这条路径改为就地显示。
- 复现证据来自 dev 实例（Vite 源码）与生产构建两种加载方式；打包产物（`release/win-unpacked`）未单独重跑，`packaged.spec.ts` 用的是既有产物。
- 端口越界（如 70000）仍由主进程 zod 拒绝，弹窗内显示的是 `E_BAD_INPUT` + zod 英文原文，未做中文文案映射。
- 用户真实 `%APPDATA%\cmdpower` 下没有 `hosts.json`，据此判断此前每次添加都在写入前就失败了；具体是哪一条输入未留痕（应用未记录被拒绝的 IPC 参数）。

## 验证证据

| 命令 | 结果 |
|---|---|
| `npx playwright test tests/e2e/host-form.spec.ts`（修复前） | 失败：`getByRole('alert')` 找不到元素 —— 复现「点了没反应」 |
| `npx playwright test`（修复后） | 15 passed / 4 skipped（2 条真实 Linux、1 条静默安装、1 条未配置目标） |
| `npx vitest run` | 27 files / 265 tests passed |
| `npx tsc --noEmit`、`npx eslint .` | 均退出码 0 |
| dev 实例复验（`ELECTRON_RENDERER_URL=http://localhost:5173` 启动） | 弹窗内出现「请填写地址和用户」 |
