/** 远端 git 查询：经 SessionManager.exec 跑 git 命令，不碰本机文件系统。 */
import type { GitStatusDto } from '../../shared/ipc'
import { parsePorcelainZ } from './parse'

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
export async function remoteGitStatus(sessions: { exec: GitExec }, sessionId: string, path: string): Promise<GitStatusDto> {
  const at = `git -C ${shellQuote(path)}`
  const empty: GitStatusDto = { branch: null, changes: null }
  try {
    const branch = await sessions.exec(sessionId, `${at} rev-parse --abbrev-ref HEAD`)
    if (branch.code !== 0) return empty
    const name = branch.stdout.trim()
    // detached HEAD 时 rev-parse 报 "HEAD"，它不是可展示的分支。
    if (!name || name === 'HEAD') return empty

    // rev-parse 不是仓库时已经退出，非仓库目录到这里最多多跑一条 status，省去二次连接往返。
    const status = await sessions.exec(sessionId, `${at} status --porcelain=v1 -z`)
    if (status.code !== 0) return empty
    return { branch: name, changes: parsePorcelainZ(status.stdout) }
  } catch {
    return empty
  }
}
