import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { posix } from 'node:path'
import { promisify } from 'node:util'
import type { GitStatusDto, GitMark, GitStatusInput } from '../../shared/ipc'
import { parsePorcelainZ } from './parse'

const run = promisify(execFile)

const GIT_TIMEOUT_MS = 3000
const CACHE_TTL_MS = 5000

/**
 * 空结果同时表示「不是仓库」与「查询失败」：两种情况下渲染层都整块隐藏标记。
 * 每次新建对象，避免调用方改写后污染后续查询（结果会经 IPC 跨进程，也可能被缓存复用）。
 */
function emptyStatus(): GitStatusDto {
  return { branch: null, changes: null }
}

/**
 * `rev-parse` 在空仓库里成功但输出为空、detached HEAD 时输出 `HEAD`，
 * 两者都不是可展示的分支名；`HEAD` 若照原样显示，面板会出现一个不存在的分支。
 */
function branchName(stdout: string): string | null {
  const name = stdout.trim()
  if (!name || name === 'HEAD') return null
  return name
}

/** Windows 的 toplevel 是 `D:/repo` 或 `D:\repo`；统一正斜杠，作为路径换算的公共口径。 */
function toPosixPath(value: string): string | null {
  const path = value.trim().replace(/\\/g, '/')
  return path.length > 0 ? path : null
}

/**
 * Windows 上同一目录可能有长路径与 8.3 短路径（`ADMINI~1`）两种写法，
 * git 报的和调用方传的未必同一种。两边都取 realpath 再比较，前缀才靠得住。
 */
async function canonical(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    return path
  }
}

/**
 * git 的变更表键相对**仓库根**，而面板关心的是相对**面板根**（即请求里的 path）的路径。
 * 在主进程一次算清：渲染层只做字符串查表，避免跨进程再比较绝对路径（短/长路径、分隔符都会踩坑）。
 * 面板根比仓库根深时，仓库里其它变更落在面板之外，直接丢弃。
 */
async function rebaseChanges(
  changes: Record<string, GitMark>,
  repoRoot: string,
  target: string,
): Promise<Record<string, GitMark>> {
  const [rootAbs, targetAbs] = await Promise.all([canonical(repoRoot), canonical(target)])
  return rebaseToPosix(changes, rootAbs.replace(/\\/g, '/'), targetAbs.replace(/\\/g, '/'))
}

/**
 * 远端版的纯字符串换算：两边都是 POSIX 绝对路径，不需要 realpath。
 * 必须用 `posix.resolve`：Windows 上 `path.resolve('/x')` 会按本地语义给出 `D:\x`。
 */
export function rebasePosixChanges(
  changes: Record<string, GitMark>,
  repoRoot: string,
  target: string,
): Record<string, GitMark> {
  return rebaseToPosix(changes, repoRoot.replace(/\/+$/, ''), posix.resolve('/', target))
}

/** 把「相对仓库根」的键换算成「相对面板根」；落在面板之外的变更丢弃。 */
function rebaseToPosix(
  changes: Record<string, GitMark>,
  repoRoot: string,
  target: string,
): Record<string, GitMark> {
  const rebased: Record<string, GitMark> = {}
  for (const [key, mark] of Object.entries(changes)) {
    const relativeKey = posix.relative(target, posix.join(repoRoot, key))
    // 空串是面板根本身，`..` 开头是面板之外：两者都不是树里的条目。
    if (relativeKey === '' || relativeKey.startsWith('..')) continue
    rebased[relativeKey] = mark
  }
  return rebased
}

type CacheEntry = { at: number; status: Promise<GitStatusDto> }

/** 按路径缓存的是 Promise 而不是结果：同一目录的并发查询共用一次 exec。 */
const cache = new Map<string, CacheEntry>()

async function readStatus(path: string): Promise<GitStatusDto> {
  try {
    // 三条命令各起一个进程而不拼成一条：转义/合并输出的收益不值得放弃清晰的退出码语义。
    const [branchResult, statusResult, rootResult] = await Promise.all([
      run('git', ['-C', path, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: GIT_TIMEOUT_MS }),
      run('git', ['-C', path, 'status', '--porcelain=v1', '-z'], { timeout: GIT_TIMEOUT_MS }),
      run('git', ['-C', path, 'rev-parse', '--show-toplevel'], { timeout: GIT_TIMEOUT_MS }),
    ])
    const repoRoot = toPosixPath(rootResult.stdout)
    const changes = parsePorcelainZ(statusResult.stdout)
    return {
      branch: branchName(branchResult.stdout),
      // 换算失败（拿不到仓库根）只是标记不显示，不影响分支与面板本身。
      changes: repoRoot ? await rebaseChanges(changes, repoRoot, path) : {},
    }
  } catch {
    // git 缺失、非仓库（退出码 128）、超时都在这里：静默降级，因为这只是面板上的装饰信息。
    return emptyStatus()
  }
}

/** 本地路径的 git 状态；任何失败都返回空结果，绝不向 IPC 层抛错。 */
export async function localGitStatus(path: string): Promise<GitStatusDto> {
  const hit = cache.get(path)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.status

  const entry: CacheEntry = { at: Date.now(), status: readStatus(path) }
  cache.set(path, entry)
  return entry.status
}

export type ExecResult = { code: number | null; stdout: string }

/** 只依赖 exec 的最小接口，便于用假实现单测；SessionManager 直接满足。 */
export type GitExec = (sessionId: string, command: string, timeoutMs?: number) => Promise<ExecResult>

/**
 * 安全地把路径塞进远端命令：用单引号包起来，内部单引号写成 `'\''`。
 * 远端 shell 一定是 POSIX（ssh exec 经 /bin/sh），单引号内一切都不展开。
 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

/** 远端路径的 git 状态；任何失败（非仓库、超时、本地会话无 exec）都返回空结果，绝不向上抛错。 */
export async function remoteGitStatus(
  sessions: { exec: GitExec },
  sessionId: string,
  path: string,
): Promise<GitStatusDto> {
  const at = `git -C ${shellQuote(path)}`
  try {
    const branch = await sessions.exec(sessionId, `${at} rev-parse --abbrev-ref HEAD`)
    if (branch.code !== 0) return emptyStatus()
    const name = branchName(branch.stdout)
    if (!name) return emptyStatus()

    // rev-parse 不是仓库时已经退出，非仓库目录到这里最多多跑两条命令，省去二次连接往返。
    const [status, root] = await Promise.all([
      sessions.exec(sessionId, `${at} status --porcelain=v1 -z`),
      sessions.exec(sessionId, `${at} rev-parse --show-toplevel`),
    ])
    if (status.code !== 0) return emptyStatus()
    const repoRoot = toPosixPath(root.stdout)
    return {
      branch: name,
      // 远端是 POSIX，直接按前缀换算；面板根固定 `/` 时键会带上仓库所在目录。
      changes: repoRoot ? rebasePosixChanges(parsePorcelainZ(status.stdout), repoRoot, path) : {},
    }
  } catch {
    return emptyStatus()
  }
}

/**
 * IPC 的分流点：本地路径绝不能走 SSH，远端路径绝不能读本机文件系统。
 * 单独成函数是为了让这条规则可被单测锁定，而 IPC handler 只做校验与转发。
 */
export async function gitStatusOf(sessions: { exec: GitExec }, input: GitStatusInput): Promise<GitStatusDto> {
  if (input.source === 'local') return await localGitStatus(input.path)
  return await remoteGitStatus(sessions, input.sessionId ?? '', input.path)
}
