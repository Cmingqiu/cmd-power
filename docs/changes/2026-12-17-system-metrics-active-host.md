# 状态栏 CPU / 内存跟随当前活动主机

| 项 | 值 |
|---|---|
| 日期 | 2026-12-17 |
| 规模 | N |
| 改动文件 | 修改：`src/shared/metrics.ts`、`src/shared/ipc.ts`、`src/main/metrics/index.ts`、`src/main/ipc.ts`、`src/renderer/src/App.tsx`、`src/renderer/src/shell/StatusBar.tsx`、`tests/unit/metrics.test.ts`、`tests/e2e/metrics.spec.ts`、`openspec/specs/system-metrics/spec.md`、`README.md`、`GLOSSARY.md`；新增：`openspec/changes/archive/2026-12-17-system-metrics-active-host/`、本文件 |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`pnpm test`（45 files / 580 tests）、`electron-vite build`、`playwright test`（metrics + shell + ui-size 共 16 passed）、`openspec validate`。未覆盖：真实 Linux 远端机（用进程内 SSH 夹具）；全量 e2e 未重跑 |

## 改了什么

状态栏的 **CPU / Memory 改为「当前主机整机指标」**：当前活动页签是已连接的 SSH 会话 → 取该会话所连目标服务器的整机值（Linux `/proc/stat`、`/proc/meminfo`，复用会话已有连接、每 2 秒一次轻量 exec）；本地会话/无会话 → 仍取本机。Network 口径不变。切换来源先清空旧值显示 `—`，SSH 连接中/断开/失败不回退本机值，同主机多页签切换保持 CPU/内存连续；CPU/内存加归属悬停提示，标签、布局、阈值、颜色与格式不变。

## 影响面

- 共享契约：`MetricSource`、`MetricsTarget`、`SystemMetrics.source`（`src/shared/metrics.ts:7-39`）；`src/shared/ipc.ts` 重导出。
- 主进程：`createMetrics` 改吃 `MetricsTarget`，新增 `/proc` 解析与远端采样（`src/main/metrics/index.ts:52-116`、`:177-419`）；`metrics:setTarget` 改为判别联合校验并把 `MetricsTarget` 传给采样器（`src/main/ipc.ts:171-174`、`:218`、`:783-790`）。
- 渲染层：`App` 按活动页签上报目标，并把 `source / hostLabel / live` 与 `key` 传给状态栏（`src/renderer/src/App.tsx:187-206`、`:493`）；`StatusBar` 只接受当前来源的更新并按 `live` 显示 `—`，CPU/内存 `<b>` 带归属 `title`（`src/renderer/src/shell/StatusBar.tsx:63-113`）。
- 调用方检索：`grep -R "metricsSetTarget\|metrics\.onUpdate\|api\.metrics\.setTarget" src` → 仅 `preload/index.ts`、`api.ts`、`App.tsx`、`StatusBar.tsx`、`main/ipc.ts`。`preload/index.ts` / `api.ts` 的 `metrics` 包装签名未改，仅透传的新目标类型由共享契约更新。
- 未确认的调用方：无（同一仓库内检索覆盖 `src`、`tests`）。

## 实现核心

1. **来源是协议的一部分**：`SystemMetrics` 带 `source`（`local` 或 `ssh + hostId`），`MetricsTarget` 带 `hostId` 与可空 `sessionId`。渲染层用来源匹配过滤在途旧更新，并用 `key` 在来源变化时重挂 `StatusBar`（`App.tsx:206`、`StatusBar.tsx:80-94`）；同主机换页签 `source` 与 `key` 不变。
2. **切换状态机（`applyTarget`，`main/metrics/index.ts:255-295`）**：来源变化清空远端读数与基线；本地目标保留后台常跑的本机读数（`sampleLocal` 每轮都跑，`:298`）以便切回立即恢复；同主机已连接页签之间只清 RTT（沿用旧行为）并保留 CPU/内存及 `/proc/stat` 上一快照；SSH `sessionId === null` 清空并停止采样。
3. **远端采样（`sampleRemote`，`:317-352`）**：`REMOTE_METRICS_COMMAND = 'cat /proc/stat /proc/meminfo'`，`withTimeout(..., 1500)`；await 后复核当前 `target` 仍是同一 host 且已连接，否则丢弃过期结果。`parseProcStat`（`:86`）把 `iowait` 计入 idle、`softirq/steal` 计入非空闲、`guest` 不重复加，主进程保存上一份聚合快照做差；`parseProcMeminfo`（`:107`）取 `MemTotal − MemAvailable`，复用 `readMemory` 的 GiB 与 1 位小数换算。单项解析失败只该项为 null；成功快照在 `remotePreviousCpu` 中保留。
4. **推送**：`shouldEmit` 先比较 `source`（`sameMetricSource`），再按展示精度比较 CPU/内存/RTT；`setTarget` 本身不采样、不探测。

## 架构

```mermaid
flowchart LR
  classDef changed fill:#eef6ff,stroke:#5a8dee
  classDef existing stroke-dasharray:4 3
  App["App.tsx<br/>按活动页签上报目标"]:::changed
  SB["StatusBar.tsx<br/>来源过滤 + 归属 title"]:::changed
  SM["shared/metrics.ts<br/>MetricSource / MetricsTarget / SystemMetrics.source"]:::changed
  IPC["main/ipc.ts<br/>metrics:setTarget 校验/接线"]:::changed
  MM["main/metrics/index.ts<br/>createMetrics"]:::changed
  EXEC["SessionManager.exec<br/>[未改]"]:::existing
  App -->|metrics.setTarget| IPC
  IPC --> MM
  SM --> App
  SM --> SB
  SM --> IPC
  SM --> MM
  MM -->|"cat /proc/stat /proc/meminfo · echo"| EXEC
  MM -->|metrics:update| SB
  App -->|source / hostLabel / live| SB
```

## 流程

```mermaid
flowchart TD
  SW["App 切换页签"] --> T["metrics:setTarget"]
  T --> A["applyTarget · main/metrics/index.ts"]
  A -->|本地 / 无会话| L["显示本机读数（sampleLocal 后台常跑）"]
  A -->|SSH 未连接| N["清空为 —，不探测"]
  A -->|同 hostId 已连接换页签| C["保留 CPU/内存，RTT 重探"]
  A -->|换主机 / 从本地回 SSH| R["清空远端读数并重建基线"]
  R --> TICK["tick()"]
  C --> TICK
  TICK --> Q{"目标为已连接 SSH?"}
  Q -->|是| X["sampleRemote：一次 exec"]
  X --> P["parseProcStat / parseProcMeminfo"]
  P --> D["相邻快照差分 CPU%，内存 used"]
  Q -->|否| S["仅本机采样"]
  D --> E["emitIfChanged"]
  S --> E
```

## 时序

```mermaid
sequenceDiagram
  participant A as App.tsx
  participant I as main/ipc.ts
  participant M as main/metrics createMetrics
  participant S as SessionManager.exec [未改]
  participant B as StatusBar.tsx
  A->>I: metrics:setTarget {kind:'ssh',hostId,sessionId}
  I->>M: setTarget(...)
  M-->>B: metrics:update（来源切换后的空快照）
  A->>B: source / hostLabel / live
  loop 每 2s tick，仅活动已连接 SSH
    M->>S: exec(sessionId,'cat /proc/stat /proc/meminfo',1500)
    S-->>M: stdout
    M->>M: await 后复核目标；过期结果丢弃
    M->>M: parse + CPU 差分
    M-->>B: metrics:update（source = hostId）
  end
  Note over B: 来源不匹配的更新直接丢弃
```

## 风险与未验证项

- **只在进程内 SSH 夹具上做真实采样 e2e**：夹具按 `cat /proc/stat /proc/meminfo` 返回固定 Linux 样本；未连真实 Linux 服务器/真实 `/proc` 做人工验证。非 Linux 远端（Windows OpenSSH 等）只按「解析失败 → `—`」处理，未实机验证。
- **内存口径依赖 `MemAvailable`**：旧内核或受限环境没有该字段 → 内存项 `—`，不回退 `MemFree`。
- **同主机多页签连续性**由单测覆盖（换 sessionId 保留 CPU/内存、清 RTT 并重探），未补多页签 e2e 用例。
- **未跑全量 e2e**：只跑 `metrics.spec.ts`、`shell.spec.ts`、`ui-size.spec.ts`（16 passed）；其余 e2e 未在本轮重跑。
- **未做视觉截图验收**：归属提示通过 DOM `title` 断言；未人工悬停观察。
- 同一地址被手工添加为两条不同主机 id 时视为不同来源，切换会重新取样。
- 远端采样 1.5 秒超时与 RTT 共用 `probeTimeoutMs`；慢链路上有效采样间隔会被拉长（单飞不堆积），不保证严格的 2 秒。

## 验证证据

| 命令 | 结果 |
|---|---|
| `pnpm typecheck` | 通过（tsc --noEmit 无输出） |
| `pnpm lint` | 通过（eslint . 无输出） |
| `pnpm test` | 45 files / 580 tests passed（最终代码上重跑） |
| `pnpm exec electron-vite build` | 通过 |
| `pnpm exec playwright test tests/e2e/metrics.spec.ts` | 7 passed（含新增归属提示/来源隔离、真实采样远端 CPU/内存 2 例） |
| `pnpm exec playwright test tests/e2e/metrics.spec.ts tests/e2e/shell.spec.ts tests/e2e/ui-size.spec.ts` | 16 passed（40.2s，最终代码） |
| `openspec validate system-metrics-active-host --strict` | valid（归档前） |
| `openspec validate system-metrics --type spec --strict` | valid（归档 + Purpose 更新后） |
| `openspec archive system-metrics-active-host -y` | 已归档到 `openspec/changes/archive/2026-12-17-system-metrics-active-host`，主 spec +2 / ~2 |

> 说明：改动的单测覆盖 `/proc` 字段映射与缺失、远端首轮基线、相邻快照 50% 差分、`MemTotal − MemAvailable`、同主机连续、换主机清空、断连重连、单项缺失、超时重试、过期结果丢弃、RTT 迟滞与阈值、IPC 判别联合校验。e2e 使用 `CMDPOWER_TEST_METRICS=1` 注入假事件验证来源过滤与归属提示；另一例关闭该开关走真实采样器 + 夹具 SSH 的 `exec`。
