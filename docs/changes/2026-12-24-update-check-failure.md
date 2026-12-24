# 修复安装后「检查更新失败」

| 项 | 值 |
|---|---|
| 日期 | 2026-12-24 |
| 规模 | N |
| 改动文件 | `src/main/updates/error.ts`（改）、`src/shared/ipc.ts`（改）、`src/renderer/src/error-text.ts`（改）、`tests/unit/update-error.test.ts`（改）、`patches/app-builder-lib@26.18.0.patch`（新增）、`pnpm-workspace.yaml`（改）、`pnpm-lock.yaml`（改） |
| 验证 | 已通过：`pnpm typecheck`、`pnpm lint`、`pnpm test`（59 files / 716 tests）；定向单测先红后绿；发布器并发复现脚本从两个实例变为一个实例；安装包重构建成功且 `latest.yml` 的 SHA-512 与 exe 一致；整理线上 release 后，真实安装包检查更新显示「已是最新」。未覆盖：真实 GitHub Actions 的下一次 `pnpm release`；本机 `pnpm build` 两次停在 Electron 下载（网络），改用本地 Electron 目录完成同等构建。 |

## 改了什么

1. 用 pnpm patch 回移 electron-builder 上游对 `PublishManager.getOrCreatePublisher` 的修复：并发上传的 exe 与 blockmap 共用同一个 publisher，只创建一个 GitHub release，不再把 `latest.yml` 和 exe 拆到两个同 tag 的 release 里。
2. 更新错误分类补漏：`net::ERR_*` 一律归 `E_UPDATE_NETWORK`；新增 `E_UPDATE_NO_RELEASE`（尚未发布可用版本）与 `E_UPDATE_RELEASE_INCOMPLETE`（发布缺少更新清单），不再落成「更新服务异常，请稍后重试」。
3. 线上 v0.1.0 的坏数据已整理：把 blockmap 补到含 exe 与 `latest.yml` 的 release，删除只有 blockmap 的重复 release。

## 影响面

- 错误分类的直接调用方：`src/main/updates/service.ts:385`、`:389`、`:519`、`:583` 把 `classifyUpdateError` 的结果写进 `UpdateState`。渲染层 `src/renderer/src/updates/status.ts:30` 的 `updateErrorText` 决定「关于CmdPower」与 toast 的文案（`src/renderer/src/SettingsDialog.tsx:465`、`:471`）。
- 发布链路：`pnpm release` → electron-builder 26.18.0 → 被 patch 的 `app-builder-lib/out/publish/PublishManager.js`；`pnpm-workspace.yaml:11` 与 `pnpm-lock.yaml` 的 `patchedDependencies` 让 CI 的 `pnpm install --frozen-lockfile` 应用同一份补丁。
- 间接影响：无其他模块读取 `UpdateErrorCode` 做分支；检索 `classifyUpdateError`、`E_UPDATE_`、`updateErrorText` 只命中上述位置与对应单测。
- 未确认调用方：无。

## 实现核心

1. **根因是 electron-builder 的发布器缓存竞态，和应用状态机无关。** `app-builder-lib@26.18.0` 的 `PublishManager.getOrCreatePublisher` 要等 `await createPublisher()` 返回后才写入 `nameToPublisher`。blockmap 和 exe 的 `artifactCreated` 几乎同时到达，两次读缓存都是空的，于是各建了一个 `GitHubPublisher`。CI 日志里能看到：02:43:09.691 和 .692 各打了一行 `publishing`，紧接着 .912 和 .917 又各打了一行 `creating GitHub release`（见 [electron-builder#10026](https://github.com/electron-userland/electron-builder/issues/10026)）。两个 publisher 分别向 GitHub POST 了一次 release，v0.1.0 下就有了 495534993（仅 blockmap）和 495534994（exe + `latest.yml`）；`electron-updater` 走 `/releases/latest` 取 `latest.yml`，得到 404。
2. **补丁严格对应上游已合并的修复。** 取 [electron-builder#10028](https://github.com/electron-userland/electron-builder/pull/10028) 及其 v26 backport [#10606](https://github.com/electron-userland/electron-builder/pull/10606) 的语义：`nameToPublisher` 改为缓存 `Promise<Publisher | null>`，同步写入，拒绝时驱逐。26.x 最新发版 26.18.1（10-26）尚未包含 11-13 才合入的 backport，因此以 `patches/app-builder-lib@26.18.0.patch` 固定这一个小改动；补丁只改编译后的 `out/publish/PublishManager.js`，未改 `getOrCreatePublisher` 的对外行为。
3. **错误码决定中文文案，原始报文仍不出主进程。** `src/main/updates/error.ts:4` 的网络正则加入 `net::err_`，`src/main/updates/error.ts:5-6` 新增两条 electron-updater 错误码/报文匹配（先于 404 判断，避免 `ERR_UPDATER_CHANNEL_FILE_NOT_FOUND` 落到泛化的 404 文案）。对应 `src/shared/ipc.ts:95-96` 与 `src/renderer/src/error-text.ts:35-36`；其他 5xx 与真正未知的异常仍回落 `E_UPDATE_UNKNOWN`。
4. **线上 v0.1.0 的整理不靠重传 126 MB 安装包。** 用 GitHub API 把 495534993 的 132,788 字节 blockmap 上传到 495534994，再删除 495534993；最终 API 只剩 release 495534994（assets：`cmdpower-Setup-0.1.0.exe`、其 `.blockmap`、`latest.yml`），`/releases/latest` 指向它。

## 流程

```mermaid
flowchart LR
  EB["electron-builder CLI [未改]"] --> PM["PublishManager.getOrCreatePublisher<br/>patches/app-builder-lib@26.18.0.patch"]
  PM --> REL["GitHub Release（唯一）[外部]"]
  SVC["UpdateService.runCheck [未改]"] -.-> CLS["classifyUpdateError<br/>src/main/updates/error.ts"]
  CLS --> CODE["UpdateErrorCode<br/>src/shared/ipc.ts"]
  CODE --> TXT["updateErrorText<br/>src/renderer/src/error-text.ts"]
  TXT -.-> UI["SettingsDialog / updateStatusText [未改]"]
```

```mermaid
flowchart TD
  E["checkForUpdates() 抛错"] --> H["classifyUpdateError(error)"]
  H -->|"net::ERR_* / ECONNRESET / ETIMEDOUT / ENOTFOUND"| NET["E_UPDATE_NETWORK"]
  H -->|"ERR_UPDATER_NO_PUBLISHED_VERSIONS"| NR["E_UPDATE_NO_RELEASE"]
  H -->|"ERR_UPDATER_CHANNEL_FILE_NOT_FOUND"| INC["E_UPDATE_RELEASE_INCOMPLETE"]
  H -->|"404 / 403 / 429"| HTTP["E_UPDATE_NOT_FOUND / FORBIDDEN / RATE_LIMITED"]
  H -->|"其他"| UNK["E_UPDATE_UNKNOWN"]
```

```mermaid
sequenceDiagram
  participant BM as blockmap artifact
  participant EX as exe artifact
  participant PM as PublishManager（已打补丁）
  participant GP as GitHubPublisher
  participant GH as GitHub Releases
  BM->>PM: scheduleUpload(blockmap)
  EX->>PM: scheduleUpload(exe)
  PM->>PM: 同步缓存 Promise，createPublisher 只调用一次
  PM-->>BM: 同一个 GitHubPublisher
  PM-->>EX: 同一个 GitHubPublisher
  BM->>GP: upload(blockmap)
  EX->>GP: upload(exe)
  GP->>GH: getOrCreateRelease（Lazy 只求值一次）
  GH-->>GP: 唯一 release
```

## 风险与未验证项

- pnpm patch 绑定 `app-builder-lib@26.18.0` 的编译产物；升级 electron-builder 时若版本变化，pnpm 会要求更新或移除补丁。上游 #10028 已在 v27.0.0-alpha.6、#10606 已在 release/v26 合入，等含它的 26.x 发版后应删补丁并锁定该版本。
- 未执行真实 GitHub Actions 的 `pnpm release`：完整发布需要再打一个 tag（会真实创建 release）。已验证的是同版本依赖下的并发 `getOrCreatePublisher` 行为、补丁后 `electron-builder --publish never` 构建，以及线上 release 状态与真实客户端的检查结果。
- 线上 release 是本次通过 GitHub API 人工整理的；旧 workflow（不带本提交）若再跑仍会生成重复 release。下一次发布必须基于含本改动的 master。
- 本机到 GitHub 的连接间歇性超时（Clash 代理）；`pnpm build` 两次卡在从 GitHub 下载 Electron 45.5.0（临时目录只到 6.7 MB），因此用 `--config.electronDist=node_modules/electron/dist` 完成打包验证。该参数是本地验证绕行，不是仓库改动；CI 的 Electron 下载不受此影响。安装包体积随本地 Electron dist 变为 126,514,289 字节，属本地产物差异。
- 5xx 与无法归类的错误仍显示「更新服务异常，请稍后重试」，这是原设计的兜底。

## 验证证据

| 命令 / 观察 | 结果 |
|---|---|
| 改动前真实安装包 `D:\app\cmdpower\cmdpower.exe`（隔离 `CMDPOWER_USER_DATA`） | 自动检查输出 `net::ERR_CONNECTION_CLOSED`；网络恢复后「关于CmdPower」显示 `检查更新失败：更新源未找到（404）`，对应 `latest.yml` 404 |
| GitHub API（修复前） | 同一 tag `v0.1.0` 有 2 个 release：495534993（仅 blockmap）、495534994（exe + latest.yml）；`publish` 日志两行 `publishing`、两行 `creating GitHub release` |
| `pnpm vitest run tests/unit/update-error.test.ts`（改动测试后、实现前） | 先红：3 failed / 1 passed（新错误码无文案；`net::ERR_TIMED_OUT` 等得到 `E_UPDATE_UNKNOWN`） |
| `pnpm vitest run tests/unit/update-error.test.ts tests/unit/update-status.test.ts tests/unit/update-service.test.ts`（实现后） | 3 files / 43 tests passed |
| `node .scratch/repro-publish-race.cjs` | 打补丁前 `same instance: false` / exit 1；打补丁后 `same instance: true`、只打印一行 `publishing` / exit 0 |
| `pnpm typecheck` | exit 0 |
| `pnpm lint` | exit 0 |
| `pnpm test` | exit 0；59 files / 716 tests passed（新增 2 条） |
| `node node_modules/electron-builder/cli.js --win nsis --publish never --config.electronDist=node_modules/electron/dist` | exit 0；生成 `release/cmdpower Setup 0.1.0.exe`、blockmap、`latest.yml`，`latest.yml` 的 sha512 与 exe 实算一致 |
| GitHub API（修复后） | 仅剩 release 495534994，3 个 assets 均为 uploaded；`/releases/latest` 返回 495534994 |
| 修复后再次启动真实安装包并读「关于CmdPower」 | `[27.3s] 已是最新`，`phase=up-to-date`（`D:\app\cmdpower` 安装的 0.1.0 自身） |
