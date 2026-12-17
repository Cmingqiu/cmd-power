## 1. 契约与主进程

- [x] 1.1 `src/shared/metrics.ts`：新增 `MetricSource`、`MetricsTarget`、`sourceOfTarget`；`SystemMetrics` 增加 `source`；保留阈值/格式化函数；`src/shared/ipc.ts` 更新导出。
- [x] 1.2 `src/main/metrics/index.ts`：导出 `/proc/stat`、`/proc/meminfo` 解析；采样器改为 `getTarget: () => MetricsTarget`，实现本机后台采样 + 活动已连接 SSH 的 2 秒远端 exec 采样、CPU 快照差分、来源切换清空/同主机连续、超时与过期结果丢弃。
- [x] 1.3 `src/main/ipc.ts`：`metrics:setTarget` schema 改为判别联合（local / ssh+hostId+sessionId），目标状态改为 `MetricsTarget` 并传给采样器。

## 2. 渲染层

- [x] 2.1 `src/renderer/src/App.tsx`：按活动页签（含连接中/断开/失败）上报 `MetricsTarget`；把期望来源、主机标签、`live` 传给 `StatusBar`。
- [x] 2.2 `src/renderer/src/shell/StatusBar.tsx`：只接受来源匹配且 live 的更新，否则显示 `—`；CPU/内存加归属 `title`（本地「来自本机的整机指标」，SSH「来自 <地址> 的整机指标」）；标签/布局/阈值不变。

## 3. 测试

- [x] 3.1 单测（先红）：解析（字段映射/缺失/非法）；采样器（远端读取、首次 CPU null、差分、本机/远端隔离、同主机连续、换主机清空、断连、失败单项降级、超时、过期结果丢弃、source 推送）；IPC 校验与接线。
- [x] 3.2 更新既有测试的 target/payload 形状，增加 tooltip、来源不匹配忽略、SSH 未连接 `—` 的 e2e。
- [x] 3.3 真实采样 e2e：夹具 SSH 服务器对 `cat /proc/stat /proc/meminfo` 返回固定内容，验证 SSH 显示远端值、切回本地恢复本机值、再切回恢复远端，RTT 仍正常。
- [x] 3.4 运行 `pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm exec playwright test tests/e2e/metrics.spec.ts`。

## 4. 文档

- [x] 4.1 更新 `openspec/specs/system-metrics/spec.md`、`README.md`、`GLOSSARY.md`；归档 OpenSpec change。
- [x] 4.2 按 `change-doc` 写改动文档并完成 Birdview 事件（verifying / completed）。

