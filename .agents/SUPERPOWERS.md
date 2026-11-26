# Superpowers 本地安装说明

## 来源与版本

- 仓库：https://github.com/obra/superpowers
- 版本：v7.0.2（2026-11-03）
- 获取：`git clone --depth 1 --branch v7.0.2 https://github.com/obra/superpowers.git`
- 安装日期：2026-11-26

## 安装位置与方式

- 位置：`.agents/skills/<skill-name>/`（DSH 项目技能根 rank 200：`<projectRoot>/.agents/skills`；同样兼容其他读取 `.agents/skills` 的 agent）。
- 方式：复制上游 `skills/*` 的 15 个技能目录，保留各自 `SKILL.md`、`references/`、`scripts/`。
- 未安装：
  - `hooks/`：DSH 没有 SessionStart hook，会话引导改由项目 `AGENTS.md` 承担。
  - slash commands：上游 v5.0 起已废弃。

## 本地适配

1. 技能正文里的 `superpowers:<skill>` 命名空间引用去掉前缀，改为裸技能名（DSH 的 `skill` 工具按 frontmatter `name` 精确匹配）。

   清理命令（PowerShell）：

   ```powershell
   Get-ChildItem .agents\skills\<skill> -Recurse -Filter *.md | ForEach-Object {
     (Get-Content $_.FullName -Raw) -replace 'superpowers:(?=[a-z])','' | Set-Content $_.FullName -NoNewline
   }
   ```

   `diagnosing-superpowers/templates/*.md` 里的 `Superpowers:` 是模板文字，不要动。

2. 会话引导：项目 `AGENTS.md` 要求开始先加载 `using-superpowers`。
3. 脚本：上游技能自带脚本是 bash；Windows 上需 Git Bash（本机 `D:\Git\bin\bash.exe`，未在 PATH）。

## 更新步骤

1. `git clone --depth 1 --branch <新 tag> https://github.com/obra/superpowers.git $env:TEMP\sp-new`
2. 删除 `.agents/skills/` 下这 15 个技能目录，重新复制 `skills/*`
3. 重跑上面的前缀清理
4. 检查每个 `SKILL.md` 的 frontmatter 仍含 `name`、`description`（DSH 必需字段）
5. 新会话验证：`skill` 工具能加载 `using-superpowers`

## 校验记录（2026-11-26）

- 15 个技能已出现在本会话技能目录中（热加载生效，无需重启）
- 9 个自带 bash 脚本经 `bash -n` 语法检查通过
- 技能目录中残留的 `superpowers:` 仅剩 `diagnosing-superpowers/templates/` 的模板文字
