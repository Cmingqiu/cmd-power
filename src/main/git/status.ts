import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { GitStatusDto, GitStatusInput } from '../../shared/ipc'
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

type CacheEntry = { at: number; status: Promise<GitStatusDto> }

/** 按路径缓存的是 Promise 而不是结果：同一目录的并发查询共用一次 exec。 */
const cache = new Map<string, CacheEntry>()

async function readStatus(path: string): Promise<GitStatusDto> {
  try {
    // 两次调用各起一个进程而不拼成一条命令：转义/合并输出的收益不值得放弃清晰的退出码语义。
    const [branchResult, statusResult] = await Promise.all([
      run('git', ['-C', path, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: GIT_TIMEOUT_MS }),
      run('git', ['-C', path, 'status', '--porcelain=v1', '-z'], { timeout: GIT_TIMEOUT_MS }),
    ])
    return { branch: branchName(branchResult.stdout), changes: parsePorcelainZ(statusResult.stdout) }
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

    // rev-parse 不是仓库时已经退出，非仓库目录到这里最多多跑一条 status，省去二次连接往返。
    const status = await sessions.exec(sessionId, `${at} status --porcelain=v1 -z`)
    if (status.code !== 0) return emptyStatus()
    return { branch: name, changes: parsePorcelainZ(status.stdout) }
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
