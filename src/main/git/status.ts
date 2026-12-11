import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { GitStatusDto } from '../../shared/ipc'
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
    // 空仓库里 rev-parse 成功但输出为空，按无分支处理。
    const branch = branchResult.stdout.trim()
    return { branch: branch.length > 0 ? branch : null, changes: parsePorcelainZ(statusResult.stdout) }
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
