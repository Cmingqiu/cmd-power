import {
  lstat,
  mkdir as makeDirectory,
  readFile as readFileBytes,
  readdir,
  realpath,
  rename as renamePath,
  rmdir,
  stat,
  unlink,
  writeFile as createFile,
  writeFile as overwriteFileBytes,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, parse, resolve } from 'node:path'
import type { LocalEntryDto } from '../../shared/ipc'
import { FileDocumentError, FILE_DOCUMENT_LIMIT } from '../fs/document'
import { removeTree, type RemoveEntryType, type RemoveFs } from '../fs/remove'

export type LocalFsErrorCode =
  | 'E_LOCALFS_PATH'
  | 'E_LOCALFS_MISSING'
  | 'E_LOCALFS_TYPE'
  | 'E_LOCALFS_DENIED'
  | 'E_LOCALFS_EXISTS'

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
 * 隐藏项只按点前缀判定。Windows 的 hidden 属性没有 Node 内置 API 可读，要读它得引入原生依赖
 * 或另起 `attrib` 进程，而本任务不允许新增原生依赖；因此 Windows 上带 hidden 属性的文件
 * 仍会作为普通条目列出。
 */
function isHiddenName(name: string): boolean {
  return name.startsWith('.')
}

/**
 * 把 Node 的 errno 收敛成可被 UI 分支处理的稳定错误码；已包装的 LocalFsError 原样透传。
 * 导出供单测直接覆盖 EACCES/EPERM 等无法在 Windows 上稳定复现的权限错误映射。
 */
export function toLocalFsError(error: unknown): LocalFsError {
  if (error instanceof LocalFsError) return error
  const message = error instanceof Error ? error.message : String(error)
  const code = (error as { code?: string }).code
  if (code === 'EACCES' || code === 'EPERM') return new LocalFsError('E_LOCALFS_DENIED', message)
  if (code === 'ENOENT') return new LocalFsError('E_LOCALFS_MISSING', message)
  // 新建文件用 'wx'：重名不能静默覆盖用户已有的文件。
  if (code === 'EEXIST') return new LocalFsError('E_LOCALFS_EXISTS', message)
  return new LocalFsError('E_LOCALFS_PATH', message)
}

async function run<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    throw toLocalFsError(error)
  }
}

function entryType(stats: { isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }): RemoveEntryType {
  if (stats.isSymbolicLink()) return 'other'
  return stats.isDirectory() ? 'dir' : stats.isFile() ? 'file' : 'other'
}

function localRemoveFs(): RemoveFs {
  return {
    lstat: (path) => run(async () => entryType(await lstat(path))),
    list: (path) =>
      run(async () =>
        (await readdir(path, { withFileTypes: true })).map((entry) => ({
          path: join(path, entry.name),
          type: entryType(entry),
        })),
      ),
    unlink: (path) => run(() => unlink(path)),
    rmdir: (path) => run(() => rmdir(path)),
  }
}

function stripExtendedPrefix(path: string): string {
  if (/^\\\\\?\\UNC\\/i.test(path)) return `\\\\${path.slice(8)}`
  if (/^\\\\\?\\[a-zA-Z]:/.test(path)) return path.slice(4)
  return path
}

/** 纯路径词法判定，导出供单测覆盖 Windows 扩展前缀；调用方对真实目录还会核对 realpath。 */
export function isFilesystemRoot(path: string): boolean {
  return [path, stripExtendedPrefix(path)].some((candidate) => {
    const resolved = resolve(candidate)
    return resolved.toLowerCase() === parse(resolved).root.toLowerCase()
  })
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
        // lstat 不跟随链接，且逐项兜底：Windows 页文件（pagefile.sys 等）会返回 EINVAL，
        // 断链或不可 stat 的条目也不该拖垮整层列表。类型已由 Dirent 给出，元数据缺失记 0。
        const entryStats = await lstat(entryPath).catch(() => undefined)
        return {
          name: dirent.name,
          path: entryPath,
          type: dirent.isDirectory() ? 'dir' : dirent.isFile() ? 'file' : 'other',
          size: entryStats?.size ?? 0,
          mtime: entryStats?.mtimeMs ?? 0,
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

/** 新建空文件：`wx` 保证不覆盖同名文件，重名与远端「同名冲突」的处理口径一致。 */
export async function writeFile(path: string): Promise<void> {
  assertAbsolutePath(path)
  return run(async () => {
    await createFile(path, '', { flag: 'wx' })
  })
}

/** 读取已有普通文件；超过上限时由主进程文档规则给出稳定错误，不截断。 */
export async function readRegularFile(path: string): Promise<Buffer> {
  assertAbsolutePath(path)
  const info = await run(() => lstat(path))
  if (!info.isFile()) throw new LocalFsError('E_LOCALFS_TYPE', `只能打开普通文件：${path}`)
  if (info.size > FILE_DOCUMENT_LIMIT) throw new FileDocumentError('E_DOCUMENT_TOO_LARGE')
  return run(() => readFileBytes(path))
}

/** 只覆盖仍存在的普通文件，不因路径丢失而悄悄新建文件。 */
export async function overwriteRegularFile(path: string, data: Uint8Array): Promise<void> {
  assertAbsolutePath(path)
  const info = await run(() => lstat(path))
  if (!info.isFile()) throw new LocalFsError('E_LOCALFS_TYPE', `只能保存普通文件：${path}`)
  await run(() => overwriteFileBytes(path, data))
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
  if (isFilesystemRoot(path)) throw new LocalFsError('E_LOCALFS_PATH', '不能删除文件系统根目录')
  await run(async () => {
    const stats = await lstat(path)
    const actual = entryType(stats) === 'dir' ? 'dir' : 'file'
    if (actual !== kind) {
      throw new LocalFsError('E_LOCALFS_TYPE', `${path} 是${actual === 'dir' ? '目录' : '文件'}，不是${kind === 'dir' ? '目录' : '文件'}`)
    }
    if (actual === 'dir' && isFilesystemRoot(await realpath(path))) {
      throw new LocalFsError('E_LOCALFS_PATH', '不能删除文件系统根目录')
    }
  })
  if (kind === 'file') {
    await run(() => unlink(path))
    return
  }
  await removeTree(localRemoveFs(), path)
}

export function homeDir(): string {
  return homedir()
}
