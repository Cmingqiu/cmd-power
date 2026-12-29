/**
 * 文件面板的路径纯函数：远端（POSIX）与本地（Windows 盘符）共用同一套
 * parentOf / joinPath / cwdChain，根路径由调用方传入，函数本身不假设 `/`。
 */

/** 本地根：`C:\`、`C:`、`\\server\share`、POSIX `/`。 */
export function isRootPath(path: string): boolean {
  if (path === '') return false
  if (path.startsWith('\\\\')) return /^\\\\[^\\]+\\[^\\]+\\?$/.test(path)
  if (/^[a-zA-Z]:$/.test(path) || /^[a-zA-Z]:[/\\]$/.test(path)) return true
  return path === '/' || /^\/+$/.test(path)
}

function windowsRootOf(path: string): string {
  if (path.startsWith('\\\\')) {
    const match = /^(\\\\[^\\]+\\[^\\]+)/.exec(path)
    return match?.[1] ?? '\\\\'
  }
  return `${path.slice(0, 2)}\\`
}

/** 分隔符跟着根走：Windows 根（盘符/UNC）用 `\`，其余保持 `/`。 */
function separatorOf(root: string): string {
  if (root.startsWith('\\\\') || /^[a-zA-Z]:/.test(root)) return '\\'
  return '/'
}

function trimTrailing(path: string): string {
  if (isRootPath(path)) return path
  return path.replace(/[/\\]+$/, '')
}

/** 父目录；根目录返回自身，UI 因此不会给出「上到根之上」的位置。 */
export function parentOf(path: string, root: string): string {
  const trimmed = trimTrailing(path)
  if (isRootPath(trimmed)) return trimmed
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (index < 0) return root
  const parent = trimmed.slice(0, index)
  if (index === 0) return '/'
  // `C:\x` 的父目录是 `C:\`，不能截成 `C:`（Windows 上那是「该盘当前目录」，语义不同）。
  return isRootPath(parent) ? windowsRootOf(`${parent}\\`) : parent
}

/**
 * 目标自身或其任意后代。分隔符按根的类型取（Windows 根用 `\`，POSIX 根用 `/`）：
 * 远端 POSIX 文件名里的反斜杠是普通字符，不能把同前缀的兄弟误当后代。
 * 没传 root 时按 parent 的字面形态推断。
 */
export function isAtOrUnder(path: string, parent: string, root?: string): boolean {
  if (path === parent) return true
  const separator =
    root !== undefined ? separatorOf(root) : /^[a-zA-Z]:/.test(parent) || parent.startsWith('\\\\') ? '\\' : '/'
  const base = separator === '/' ? parent.replace(/\/+$/, '') : parent.replace(/\\+$/, '')
  return path.startsWith(`${base}${separator}`)
}

/** 拼接子项：根与非根都只多一个分隔符。 */
export function joinPath(parent: string, name: string, root: string): string {
  const sep = separatorOf(root)
  const base = parent === '' ? root : trimTrailing(parent)
  if (base === '/') return `/${name}`
  return base.endsWith(sep) ? `${base}${name}` : `${base}${sep}${name}`
}

/**
 * 绝对路径的祖先链，首个元素是传进来的根（不是文件系统的 `/`）：
 * root `C:\` + `C:\work\app` → ['C:\\', 'C:\\work', 'C:\\work\\app']。
 * 不在根下的路径不参与跟随，返回空数组。
 */
export function cwdChain(path: string, root: string): string[] {
  if (!path || !root || !isUnderRoot(path, root)) return []
  const relative = relativeTo(path, root)
  if (relative === '') return [root]
  const chain = [root]
  let current = root
  for (const part of relative.split('/')) {
    if (part === '') continue
    current = joinPath(current, part, root)
    chain.push(current)
  }
  return chain
}

/** 根下的相对路径（POSIX 风格，与 git 变更表的键一致）；根自身返回空串。 */
export function relativeTo(path: string, root: string): string {
  if (!isUnderRoot(path, root)) return ''
  const rest = path.startsWith(root) ? path.slice(root.length) : path.slice(root.length + 1)
  return rest.split(/[/\\]+/).filter(Boolean).join('/')
}

/** 前缀比较，大小写不敏感：Windows 盘符与用户输入的路径大小写都可能不一致。 */
function isUnderRoot(path: string, root: string): boolean {
  if (root === '/') return path.startsWith('/')
  const prefix = root.endsWith('\\') || root.endsWith('/') ? root : `${root}${separatorOf(root)}`
  return path.toLowerCase() === root.toLowerCase() || path.toLowerCase().startsWith(prefix.toLowerCase())
}

/** 路径末段名（上传选中的本地文件路径用它取名）。 */
export function baseNameOf(path: string): string {
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return index >= 0 ? path.slice(index + 1) : path
}

/** 测试 ID 里不能出现分隔符与盘符冒号；其余字符原样保留，中文与空格都不改写。 */
export function pathId(path: string): string {
  return path.replace(/^[/\\]+/, '').replace(/[:/\\]+/g, '-') || 'root'
}
