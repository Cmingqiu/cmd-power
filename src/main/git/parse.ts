import type { GitMark } from '../../shared/ipc'

/** 组合状态（`MM`、`AM`、`MD`）归并时的优先级：面板每行只放得下一个字符。 */
const MARK_PRIORITY: readonly GitMark[] = ['D', 'R', 'A', 'M']

/**
 * 组合状态（`MM`、`AM`、`MD`）只能归并成单字符，优先级按「信息量大的在前」排：
 * 删除/重命名若被 M 盖掉，用户就看不出来文件已经不在原位了。
 */
function pickMark(index: string, worktree: string): GitMark | undefined {
  if (index === '?') return 'U'
  // `XY` 之类无法识别的组合返回 undefined，不猜一个字母。
  return MARK_PRIORITY.find((mark) => index.includes(mark) || worktree.includes(mark))
}

/**
 * `git status --porcelain=v1 -z` 的条目形如 `XY <path>\0`，重命名/复制条目后面紧跟源路径 `\0<path>\0`，
 * 因此必须额外吃掉一段，否则源路径会被当成下一条的状态码。
 *
 * 路径统一成正斜杠：面板的 TreeEntry.path 与 git 输出的相对路径都按正斜杠对齐，
 * 否则 Windows 上永远匹配不上。
 */
export function parsePorcelainZ(stdout: string): Record<string, GitMark> {
  const changes: Record<string, GitMark> = {}
  const entries = stdout.split('\0')

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    // 末尾的 \0 会切出一个空串；`XY p` 至少四位，更短的条目是残缺输出。
    if (!entry || entry.length < 4) continue

    const status = entry.slice(0, 2)
    const renamed = status[0] === 'R' || status[0] === 'C' || status[1] === 'R'
    const path = entry.slice(3).replace(/\\/g, '/')

    const mark = pickMark(status[0] ?? '', status[1] ?? '')
    if (mark) changes[path] = mark
    // git 把目标路径写在本条、源路径单列下一条：漏掉就把它当成下一条的状态码，连带吃掉后续条目。
    if (renamed) index += 1
  }

  return changes
}
