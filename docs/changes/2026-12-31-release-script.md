# 发版脚本：升级版本号并推送 tag

| 项 | 值 |
|---|---|
| 日期 | 2026-12-31 |
| 规模 | M |
| 改动文件 | `scripts/release.mjs`（新增）、`package.json`（修改） |
| 验证 | 已通过：`node --check scripts/release.mjs`、`pnpm exec eslint scripts/release.mjs`、临时 bare 远端下的 `patch`/`minor` 全流程与异常拦截演练；未覆盖：真实仓库推送 |

## 改了什么

新增 `pnpm release:patch` / `release:minor` / `release:major`，一条命令完成：按语义化版本规则升级 `package.json` 版本号 → 提交 `chore(release): vX.Y.Z` → 推送分支 → 创建并推送同名 annotated tag。推 tag 后会触发既有的 `.github/workflows/release.yml` 构建与发布。

## 影响面

- 直接调用方：`package.json` 的 `scripts` 新增三个入口，均调用 `scripts/release.mjs`。
- 间接影响：新增的 tag 会触发未改动的 `.github/workflows/release.yml`；该工作流的「tag 与 `package.json` 版本一致」校验由本脚本保证成立，校验本身保留。
- 原有 `pnpm release` 本地打包发布行为不变。

## 实现核心

- 先校验再改动（`scripts/release.mjs:31`–`66`）：参数合法、工作区干净、当前分支有上游、`git fetch` 后本地不落后、`package.json` 版本为 `x.y.z`、本地和远端都不存在目标 tag。任何一项不满足都在写入文件前退出。
- 推送顺序即防线（`scripts/release.mjs:75`–`80`）：先 `git commit`，再推分支，然后才 `git tag -a` 并推 tag。分支推送被拒时不会产生远端 tag，也就不会触发 CI 发布半成品。
- 失败提示（`scripts/release.mjs:81`–`86`）：中断时不自动回滚，提示用 `git status` / `git tag` 检查后手动补齐或回退，避免脚本做破坏性操作。

## 流程

```mermaid
flowchart LR
  pkg["package.json scripts"] --> rel["scripts/release.mjs"]
  rel --> pre["前置校验: 干净/上游/tag 不存在"]
  pre --> bump["改 version 并 commit"]
  bump --> pushb["git push 分支"]
  pushb --> tag["git tag -a vX.Y.Z"]
  tag --> pusht["git push tag"]
  pusht -.-> ci["release.yml [未改]"]
```

## 风险与未验证项

- 只在临时仓库 + 本地 bare 远端验证，没有向真实 GitHub 远端推送；真实推送会触发 Release，属于有意未执行。
- `major` 升级、缺少上游分支、detached HEAD、本地或远端已存在同名 tag、推送中途失败等分支未逐一演练，仅按代码路径确认。
- 脚本只接受 `x.y.z` 形式且无预发布后缀的当前版本；带 `-beta` 等后缀会被明确拒绝。
- 脚本不运行 typecheck/lint/test，验证仍由 tag 触发的 CI 完成；若 CI 失败，tag 已推送，需要修复后再升级一个新版本。

## 验证证据

| 命令 / 场景 | 结果 |
|---|---|
| `node --check scripts/release.mjs` | 通过 |
| `pnpm exec eslint scripts/release.mjs` | 通过 |
| 临时仓库执行 `node scripts/release.mjs patch`（0.2.0） | 生成 `chore(release): v0.2.1`，工作区干净，分支与 tag 均推送至 bare 远端，远端分支头 = tag 提交 = 本地 HEAD |
| 临时仓库执行 `node scripts/release.mjs minor`（0.2.0） | 版本变为 0.3.0，远端 peeled tag 提交与 `git rev-parse v0.3.0^{commit}` 一致 |
| 脏工作区执行 `node scripts/release.mjs patch` | 退出码 1，版本未变 |
| 非法参数 `node scripts/release.mjs foo` | 退出码 1 |
| 本地落后远端时执行 `node scripts/release.mjs minor` | 退出码 1，版本未变、未新建 tag |
