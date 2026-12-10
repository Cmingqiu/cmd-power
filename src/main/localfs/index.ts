import { lstat, mkdir as makeDirectory, readdir, rename as renamePath, rmdir, stat, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { LocalEntryDto } from '../../shared/ipc'

export type LocalFsErrorCode = 'E_LOCALFS_PATH' | 'E_LOCALFS_MISSING' | 'E_LOCALFS_TYPE' | 'E_LOCALFS_DENIED'

/** 本地文件系统的稳定错误码：IPC 层原样转成 `IpcResult` 的失败分支。 */
export class LocalFsError extends Error {
  constructor(
    readonly code: LocalFsErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'LocalFsError'
  }
}

/** 只做参数校验：本地终端已有同等权限，面板再设 root jail 不提升安全边界（设计 D4）。 */
function assertAbsolutePath(path: string): void {
  if (path.length === 0 || path.includes('\0') || !isAbsolute(path)) {
    throw new LocalFsError('E_LOCALFS_PATH', `不是有效的绝对路径：${path}`)
  }
}

/**
 * 隐藏项按点前缀判定。Windows 的 hidden 属性 Node 没有直接 API，要读它得加重依赖或另起
 * `attrib` 进程；按 Task 9 brief 的取舍，这里不识别 Windows 隐藏属性。
 */
function isHiddenName(name: string): boolean {
  return name.startsWith('.')
}

/** 把 Node 的 errno 收敛成四种可被 UI 分支处理的错误码。 */
function toLocalFsError(error: unknown): LocalFsError {
  if (error instanceof LocalFsError) return error
  const message = error instanceof Error ? error.message : String(error)
  const code = (error as { code?: string }).code
  if (code === 'EACCES' || code === 'EPERM') return new LocalFsError('E_LOCALFS_DENIED', message)
  if (code === 'ENOENT') return new LocalFsError('E_LOCALFS_MISSING', message)
  return new LocalFsError('E_LOCALFS_PATH', message)
}

async function run<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    throw toLocalFsError(error)
  }
}

export async function listDir(path: string): Promise<LocalEntryDto[]> {
  assertAbsolutePath(path)
  return run(async () => {
    // stat 跟随符号链接：指向目录的链接也应能展开。
    const stats = await stat(path)
    if (!stats.isDirectory()) throw new LocalFsError('E_LOCALFS_TYPE', `不是目录：${path}`)

    const dirents = await readdir(path, { withFileTypes: true })
    const entries = await Promise.all(
      dirents.map(async (dirent): Promise<LocalEntryDto> => {
        const entryPath = join(path, dirent.name)
        // lstat 不跟随链接：断链条目不该让整层列表失败。
        const entryStats = await lstat(entryPath)
        return {
          name: dirent.name,
          path: entryPath,
          type: dirent.isDirectory() ? 'dir' : dirent.isFile() ? 'file' : 'other',
          size: entryStats.size,
          mtime: entryStats.mtimeMs,
          isHidden: isHiddenName(dirent.name),
        }
      }),
    )

    return entries.sort((left, right) => {
      if (left.type === 'dir' && right.type !== 'dir') return -1
      if (right.type === 'dir' && left.type !== 'dir') return 1
      return left.name.localeCompare(right.name)
    })
  })
}

export async function mkdir(path: string): Promise<void> {
  assertAbsolutePath(path)
  return run(async () => {
    await makeDirectory(path)
  })
}

export async function rename(from: string, to: string): Promise<void> {
  assertAbsolutePath(from)
  assertAbsolutePath(to)
  return run(async () => {
    await renamePath(from, to)
  })
}

export async function remove(path: string, kind: 'dir' | 'file'): Promise<void> {
  assertAbsolutePath(path)
  return run(async () => {
    const stats = await lstat(path)
    const actual = stats.isDirectory() ? 'dir' : 'file'
    if (actual !== kind) {
      throw new LocalFsError('E_LOCALFS_TYPE', `${path} 是${actual === 'dir' ? '目录' : '文件'}，不是${kind === 'dir' ? '目录' : '文件'}`)
    }
    // 与远端 rmdir 语义一致：只删空目录，非空目录先由面板逐个删。
    if (kind === 'dir') await rmdir(path)
    else await unlink(path)
  })
}

export function homeDir(): string {
  return homedir()
}
