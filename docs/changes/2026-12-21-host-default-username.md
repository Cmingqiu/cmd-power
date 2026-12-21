# 添加主机：用户留空默认 root

| 项 | 值 |
|---|---|
| 日期 | 2026-12-21 |
| 规模 | S |
| 改动文件 | `src/renderer/src/dialogs.tsx`（修改）、`tests/e2e/host-form.spec.ts`（修改） |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`pnpm test`（586 passed）、`pnpm test:e2e -- tests/e2e/host-form.spec.ts`（2 passed）；未覆盖：全量 Electron e2e、打包产物 |

## 改了什么

添加主机时用户栏留空不再被当作缺失必填项：提交自动使用默认用户名 `root`（与占位符一致），手填用户名仍优先。地址留空时提示改为「请填写地址」，不再连带提到用户。

根因：`HostsDialog.submit` 原来直接判断 `!username.trim()` 并提示「请填写地址和用户」，但 `root` 只是用户输入框的 `placeholder`，状态初始值是空串，提交时也没有兜底值，所以看起来「用户已填 / 用了默认值」却仍被校验拦下。

## 影响面

- 直接改动：`HostsDialog.submit`（`src/renderer/src/dialogs.tsx:46`）先校验地址，再以 `username.trim() || DEFAULT_SSH_USERNAME` 提交（`:67`）；默认常量 `DEFAULT_SSH_USERNAME`（`:6`）同时用于占位符（`:188`）。
- 下游未改：`AddHostInput.username` 仍是非空字符串；默认值在渲染层填入后，主进程 `addHostSchema`（`src/main/ipc.ts:82`）和 `HostsStore.add`（`src/main/store/hosts.ts:99`）照常校验与保存。
- 范围：只影响主机管理弹框新添加的手动主机；已保存主机、`~/.ssh/config` 导入条目的用户名解析未改。未发现其他调用方依赖「空用户名被拒」的旧行为。

## 验证

| 命令/场景 | 结果 |
|---|---|
| `pnpm test:e2e -- tests/e2e/host-form.spec.ts`（修复前） | 失败（预期红灯）：同一输入仍显示「请填写地址和用户」，主机列表为 0 条 |
| `pnpm test:e2e -- tests/e2e/host-form.spec.ts`（修复后） | 2 passed：留空默认 `root@…:22`、手填用户优先，缺地址 / 缺私钥路径 / 主进程拒绝提示仍正常 |
| `pnpm typecheck`、`pnpm lint` | 退出码 0 |
| `pnpm test` | 45 个测试文件、586 条测试通过 |
