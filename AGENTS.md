# 项目约定

## Superpowers（`.agents/skills/`，v7.0.2 本地副本）

本项目已按 skill 方式接入 Superpowers：`.agents/skills/` 下有 15 个技能，技能名是裸名（`brainstorming`、`writing-plans`、`test-driven-development`、`systematic-debugging` 等），不是 `superpowers:` 前缀。

- 每个新会话开始，先调用 `skill` 加载 `using-superpowers`，再按它的规则在动手前加载匹配的 skill。
- 设计与计划默认落到 `docs/superpowers/specs/`、`docs/superpowers/plans/`。
- 辅助脚本是 bash 脚本；本机 Git Bash 在 `D:\Git\bin\bash.exe` 且不在 PATH，调用时用 `& 'D:\Git\bin\bash.exe' <脚本绝对路径> <参数>`。
- 来源、适配与更新步骤见 `.agents/SUPERPOWERS.md`。
