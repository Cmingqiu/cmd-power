/**
 * 路径候选规则：只在参数位、只对 `/`、`~`、`./`、`../` 起首的 token 生成，
 * 目录补 `/`，含空格或 shell 元字符时加引号，使补全结果是一条可直接执行的命令。
 * 相对路径（`./`、`../`）在没有可靠 cwd 时无法还原成绝对路径，spec 明确要求不猜，所以一律不出候选。
 */

export type PathTokenKind = 'absolute' | 'home' | 'relative'

export type PathEntry = {
  /** 来源主机上的绝对路径（不带引号，不展开 ~）。 */
  path: string
  isDir: boolean
  /** 最近使用时间与频次：候选跨来源排序要用，缺省按「从未用过、1 次」处理。 */
  lastUsed?: number
  useCount?: number
}

export type PathContext = {
  line: string
  /** 光标位置（字符下标）。 */
  cursor: number
  /** 来源主机的路径历史：按主机隔离由调用方保证。 */
  entries: readonly PathEntry[]
  /** 远端家目录；没有它就不展开 ~，也不猜。 */
  homeDir?: string
}

export type PathCandidate = {
  /** 补全后的整行文本：可直接交给候选合并，也可用于断言「可直接执行」。 */
  text: string
  /** 需要从光标前删掉的字符数；加引号时要重写整个 token。 */
  eraseCount: number
  /** 需要追加到输入行的文本。 */
  insertText: string
  /** 透传路径历史的使用信息，供 candidates.ts 做跨来源排序。 */
  lastUsed: number
  useCount: number
}

type Token = { text: string; start: number }

/** shell 里有特殊含义、不加引号就会被拆词或展开的字符。 */
const UNSAFE_PATH_CHAR = /[\s"'`$\\&;|<>()*?[\]{}!#]/

export function pathTokenKind(token: string): PathTokenKind | null {
  if (token.startsWith('/')) return 'absolute'
  if (token === '~' || token.startsWith('~/')) return 'home'
  if (token.startsWith('./') || token.startsWith('../')) return 'relative'
  return null
}

/** 命令名位 = 首个非空白字符到第一个空白之间；出现空白分隔后才可能是参数位。 */
export function isArgumentPosition(line: string, cursor: number): boolean {
  return /\s/.test(line.slice(0, cursor).trimStart())
}

export function currentToken(line: string, cursor: number): Token {
  const before = line.slice(0, cursor)
  const text = /\S*$/.exec(before)?.[0] ?? ''
  return { text, start: before.length - text.length }
}

function normalizePath(path: string): string {
  return path === '/' ? path : path.replace(/\/+$/, '')
}

function withTrailingSlash(path: string): string {
  return path.endsWith('/') ? path : `${path}/`
}

/** 家目录内的绝对路径换成 `~/...`；家目录外没有可靠的展示形式。 */
function homeRelative(absolute: string, home: string): string | null {
  if (absolute === home) return '~'
  if (absolute.startsWith(`${home}/`)) return `~${absolute.slice(home.length)}`
  return null
}

function escapeDoubleQuoted(path: string): string {
  return path.replace(/["\\$`]/g, '\\$&')
}

function quotePath(path: string): string {
  // 交互式 shell 对 ! 做历史展开，双引号挡不住，这种情况改用单引号。
  if (path.includes('!')) return `'${path.replace(/'/g, "'\\''")}'`
  return `"${escapeDoubleQuoted(path)}"`
}

function buildCompletion(
  line: string,
  cursor: number,
  token: Token,
  target: string,
  usage: { lastUsed: number; useCount: number },
): PathCandidate {
  const before = line.slice(0, token.start)
  const after = line.slice(cursor)
  if (UNSAFE_PATH_CHAR.test(target)) {
    const quoted = quotePath(target)
    // 引号必须加在 token 起首，已输入的字符没法原样保留，只能整段重写。
    return { text: before + quoted + after, eraseCount: token.text.length, insertText: quoted, ...usage }
  }
  return { text: before + target + after, eraseCount: 0, insertText: target.slice(token.text.length), ...usage }
}

export function pathCandidates(context: PathContext): PathCandidate[] {
  const { line, cursor, entries, homeDir } = context
  if (!isArgumentPosition(line, cursor)) return []

  const token = currentToken(line, cursor)
  const kind = pathTokenKind(token.text)
  if (kind === null || kind === 'relative') return []
  if (kind === 'home' && homeDir === undefined) return []

  const home = homeDir === undefined ? null : normalizePath(homeDir)
  const byTarget = new Map<string, PathCandidate>()
  for (const entry of entries) {
    const absolute = normalizePath(entry.path)
    const display = kind === 'home' ? (home === null ? null : homeRelative(absolute, home)) : absolute
    if (display === null) continue
    const target = entry.isDir ? withTrailingSlash(display) : display
    // 没有剩余文本或前缀对不上都不是候选。
    if (target.length <= token.text.length || !target.startsWith(token.text)) continue

    const usage = { lastUsed: entry.lastUsed ?? 0, useCount: entry.useCount ?? 1 }
    const existing = byTarget.get(target)
    if (existing) {
      // 同一目标在历史里出现多次时保留使用信息更强的那条，跨来源排序才有意义。
      const stronger =
        usage.lastUsed > existing.lastUsed ||
        (usage.lastUsed === existing.lastUsed && usage.useCount > existing.useCount)
      if (stronger) byTarget.set(target, buildCompletion(line, cursor, token, target, usage))
      continue
    }
    byTarget.set(target, buildCompletion(line, cursor, token, target, usage))
  }

  return [...byTarget.values()].sort(
    (a, b) => a.text.length - b.text.length || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0),
  )
}
