# 可发布的更新源与发布工作流（工单 02）

| 项 | 值 |
|---|---|
| 日期 | 2026-12-23 |
| 规模 | M |
| 改动文件 | 修改：`package.json`、`pnpm-lock.yaml`、`README.md`；新增：`.github/workflows/release.yml`、`docs/changes/2026-12-23-release-pipeline.md` |
| 验证 | 已通过：`pnpm install --frozen-lockfile`、`pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm build`、产物校验脚本；未覆盖：GitHub Actions 远端运行与真实上传/发布 |

## 改了什么

项目现在具备发布 Windows 自动更新源的能力：`electron-updater@6.8.11` 是精确锁定的运行时依赖；打包配置显式指定 GitHub Releases `Cmingqiu/cmd-power` 的 `latest` 频道、`releaseType: release`；推送 `v*` tag 或手动触发 `Release` 工作流会先校验 tag 与 `package.json` 版本一致，跑 typecheck/lint/test，再用工作流自带 `GITHUB_TOKEN` 执行 `pnpm release` 上传安装包与更新清单。`pnpm build` 仍是本地打包，并显式 `--publish never`。

## 影响面

- 依赖：`package.json:21` 的 `dependencies.electron-updater` 固定为 `6.8.11`，`pnpm-lock.yaml` 锁定解析结果；本轮没有源码 import 它，但打包后的 `app.asar` 已包含 `node_modules/electron-updater`（69 个条目）与其它生产依赖，`vitest`/`electron-builder`/`typescript` 等 devDependencies 未进入。
- 脚本：`package.json:13` 的 `build` 增加 `--publish never`，本地与 CI 误触发都不会上传；`package.json:14` 新增 `release`，使用 `--publish always`，只供发布工作流调用。
- 打包配置：`package.json:85-93` 的 `build.publish` 由 electron-builder 读取。`--publish never` 时仍写出 `release/latest.yml` 与 `release/win-unpacked/resources/app-update.yml`，只是不执行上传；`--publish always` 会按同一配置创建正式 release 并上传 `.exe`、`.exe.blockmap`、`latest.yml`。
- 工作流：`.github/workflows/release.yml:3-7` 仅响应 `v*` tag push 与 `workflow_dispatch`；`:9-10` 顶层权限只有 `contents: write`；`:12-14` 按仓库串行化发布；`:57-59` 只有发布步骤拿到 `GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}`，仓库内无凭据。
- 文档：`README.md:126` 新增「发布」章节，给出改版本、打 tag、手动触发、上传产物与无签名提醒。
- 未触碰应用源码、设置、更新引擎或其它票的文件；`feat/client-update` 未合并。

## 实现核心

1. **配置即更新源**：更新源只写在 `package.json:85-93`，electron-builder 在打包时生成 `resources/app-update.yml`（`provider: github`、`owner: Cmingqiu`、`repo: cmd-power`、`channel: latest`、`releaseType: release`、`updaterCacheDirName: cmdpower-updater`），内置 `latest.yml` 由同一个 publish 配置推导，避免两个来源漂移。
2. **本地构建与发布分离**：`build` 与 `release` 只差 `--publish` 参数（`package.json:13-14`）。前者保留原命令的打包结果并禁止隐式发布；后者显式发布，避免依赖 electron-builder 在 CI 中对 `publish` 缺省的隐式推断。
3. **标签闸门与最小权限**：`.github/workflows/release.yml:24-33` 是一个实际执行过的 PowerShell 脚本，tag ref 时要求 `GITHUB_REF_NAME === "v" + package.json version`，不匹配 `throw` 在安装依赖前失败；手动分支触发没有 tag 可比，按当前 `package.json` 版本发布。发布令牌只在最后一步通过环境变量传入，checkout 不持久化凭据。

## 流程

```mermaid
flowchart LR
  T["github: push tag v* / workflow_dispatch"] --> W[".github/workflows/release.yml"]
  W --> V["Verify release tag matches package.json version\n(tag ref 时 v + version)"]
  V --> I["pnpm install --frozen-lockfile"]
  I --> C["pnpm typecheck / lint / test"]
  C --> R["package.json:14 pnpm release"]
  R --> E["electron-builder\npackage.json:85-93 publish"]
  E --> A["release/win-unpacked/resources/app-update.yml"]
  E --> L["release/latest.yml"]
  E -. "仅 --publish always + GH_TOKEN" .-> G["GitHub Releases Cmingqiu/cmd-power"]
  B["package.json:13 pnpm build\n--publish never"] --> E
```

## 风险与未验证项

- **Actions 远端发布未执行**：按要求未推 tag、未发布 Release、未上传任何构建；工作流只做了本地 YAML 解析、结构断言与标签脚本的真实执行。首次真实发布仍需维护者观察 Actions 日志与 GitHub Release 资产。
- **无签名**：`Get-AuthenticodeSignature` 实测 `NotSigned`；Windows 可能提示未知发布者或拦截，README 已注明这是内部通道。
- **手动触发不校验 tag**：`workflow_dispatch` 在分支上按 `package.json` 当前版本直接发布（选择 tag ref 时才会校验）；工作流本身不阻止把带预发布后缀的 `package.json` 版本作为正式 release 发布（`releaseType` 固定为 `release`），需要维护者按 `README.md:130` 的版本约定操作。
- **真实更新链路**：electron-updater 的下载/校验/安装由后续票实现；本票只验证了依赖进入打包产物、清单与来源配置正确。
- 本地 `pnpm install` 后 `node_modules/electron/dist` 缺失（pnpm `allowBuilds` 未列 `electron`，属仓库既有情况），已按 README 执行 `node node_modules/electron/install.js`；`electron-builder` 构建时自行下载了 Electron 压缩包，不影响本次打包结果，也未修改 `pnpm-workspace.yaml`。

## 验证证据

| 命令 / 检查 | 结果 |
|---|---|
| `pnpm install --frozen-lockfile`（干净安装后与加依赖后各一次） | 通过（exit 0） |
| `pnpm typecheck` | 通过 |
| `pnpm lint` | 通过 |
| `pnpm test` | 通过：47 个测试文件 / 613 条测试 |
| `pnpm build` | 通过：exit 0，79.1s；生成 `release/cmdpower Setup 0.1.0.exe`（126,421,717 bytes）、同名校验的 `.exe.blockmap`（132,536 bytes）、`release/latest.yml`（345 bytes）、`release/win-unpacked/resources/app-update.yml`（124 bytes） |
| `node .scratch/verify-release.mjs`（worktree 内未提交的校验脚本） | 通过：45/45 checks；核对依赖与 lock、workflow 结构/权限/token 引用、tag 脚本三组用例（`v0.1.0` exit 0；`v9.9.9` 与 `0.1.0` 非 0）、`latest.yml` 版本与 sha512/size 对实际安装包、`app-update.yml` 来源、`app.asar` 内 electron-updater 版本与 devDependencies 排除、配置无 token/secret/硬编码凭据 |
| `app-update.yml` 内容 | `owner: Cmingqiu`、`repo: cmd-power`、`provider: github`、`channel: latest`、`releaseType: release`、`updaterCacheDirName: cmdpower-updater` |
| `latest.yml` 内容 | `version: 0.1.0`，`path`/`files[0].url` 为 `cmdpower-Setup-0.1.0.exe`（与 electron-builder GitHub 上传名一致），sha512 与 size 与实际安装包一致 |
| `Get-AuthenticodeSignature`（安装包） | `NotSigned` |
| 全量 `pnpm test:e2e` | 本票未运行：本票未改应用源码/UI，仅配置与构建链路；E2E 由后续票负责 |
