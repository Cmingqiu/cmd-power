import { createReadStream, createWriteStream } from 'node:fs'
import { stat as statLocal } from 'node:fs/promises'
import { posix } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { SFTPWrapper } from 'ssh2'
import { removeTree, type RemoveEntryType, type RemoveFs } from '../fs/remove'
import type { SshConnection } from './connect'

export type RemoteEntryType = 'dir' | 'file' | 'symlink' | 'other'

export type RemoteEntry = {
  name: string
  /** 绝对路径，便于面板直接拿去用。 */
  path: string
  type: RemoteEntryType
  size: number
  mode: number
  mtime: number
  isHidden: boolean
}

export type SftpErrorCode =
  | 'E_SFTP_NOT_FOUND'
  | 'E_SFTP_PERMISSION'
  | 'E_SFTP_FAILURE'
  | 'E_SFTP_UNSUPPORTED'
  | 'E_SFTP_EOF'
  | 'E_SFTP_CANCELLED'
  | 'E_SFTP_UNKNOWN'

/** SFTP 协议状态码 → 稳定的错误码。文案由 UI 按错误码决定。 */export function mapSftpErrorCode(code: number | undefined): SftpErrorCode {
  switch (code) {
    case 1:
      return 'E_SFTP_EOF'
    case 2:
      return 'E_SFTP_NOT_FOUND'
    case 3:
      return 'E_SFTP_PERMISSION'
    case 4:
    case 5:
      return 'E_SFTP_FAILURE'
    case 8:
      return 'E_SFTP_UNSUPPORTED'
    default:
      return 'E_SFTP_UNKNOWN'
  }
}

export class SftpError extends Error {
  constructor(
    readonly code: SftpErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'SftpError'
  }
}

type RawAttrs = {
  size?: number
  mode?: number
  mtime?: number
}

const S_IFMT = 0o170000
const S_IFDIR = 0o040000
const S_IFLNK = 0o120000
const S_IFREG = 0o100000

/** 把 ssh2 的目录项规整成面板需要的形状。 */
export function describeEntry(dirPath: string, name: string, attrs: RawAttrs | undefined): RemoteEntry {
  const mode = attrs?.mode ?? 0
  const kind = mode & S_IFMT
  const type: RemoteEntryType =
    kind === S_IFDIR ? 'dir' : kind === S_IFLNK ? 'symlink' : kind === S_IFREG ? 'file' : 'other'
  const base = dirPath === '/' ? '' : dirPath.replace(/\/+$/, '')
  return {
    name,
    path: `${base}/${name}`,
    type,
    size: attrs?.size ?? 0,
    mode,
    mtime: attrs?.mtime ?? 0,
    isHidden: name.startsWith('.'),
  }
}

function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: string }).name === 'AbortError'
}

/**
 * 远端文件系统门面：一次连接复用一条 SFTP 通道，调用方只看到 Promise 与稳定错误码。
 */
export class RemoteFs {
  private homeCache: string | undefined

  private constructor(private readonly sftp: SFTPWrapper) {}

  static open(connection: SshConnection): Promise<RemoteFs> {
    return new Promise((resolve, reject) => {
      connection.client.sftp((error, sftp) => {
        if (error) {
          reject(new SftpError(mapSftpErrorCode((error as { code?: number }).code), error.message))
          return
        }
        resolve(new RemoteFs(sftp))
      })
    })
  }

  async listDir(path: string): Promise<RemoteEntry[]> {
    // 自己走 opendir → readdir(handle) → close 的循环：
    // ssh2 的 path 版 readdir 在收到 EOF 后会直接关通道，暴露不了权限/不存在这类错误。
    const handle = await this.call<Buffer>('opendir', path)
    const items: { filename: string; attrs?: RawAttrs }[] = []
    try {
      for (;;) {
        try {
          const batch = await this.call<{ filename: string; attrs?: RawAttrs }[]>('readdir', handle)
          items.push(...batch)
        } catch (error) {
          if (error instanceof SftpError && error.code === 'E_SFTP_EOF') break
          throw error
        }
      }
    } finally {
      await this.call<void>('close', handle).catch(() => {})
    }

    return items
      .filter((item) => item.filename !== '.' && item.filename !== '..')
      .map((item) => describeEntry(path, item.filename, item.attrs))
      .sort((left, right) => {
        if (left.type === 'dir' && right.type !== 'dir') return -1
        if (right.type === 'dir' && left.type !== 'dir') return 1
        return left.name.localeCompare(right.name)
      })
  }

  private async entryAt(path: string, method: 'stat' | 'lstat'): Promise<RemoteEntry> {
    const attrs = await this.call<RawAttrs>(method, path)
    const name = path === '/' ? '/' : (path.split('/').pop() ?? path)
    return describeEntry(path.slice(0, Math.max(0, path.length - name.length)) || '/', name, attrs)
  }

  async stat(path: string): Promise<RemoteEntry> {
    return this.entryAt(path, 'stat')
  }

  /** 不跟随链接的类型与属性；递归删除用它辨别真实目录与 symlink。 */
  async lstat(path: string): Promise<RemoteEntry> {
    return this.entryAt(path, 'lstat')
  }

  /** 远端家目录：`~` 路径候选要用，结果在连接生命周期内缓存。 */
  async home(): Promise<string> {
    if (this.homeCache) return this.homeCache
    const value = await this.call<string>('realpath', '.')
    this.homeCache = value
    return value
  }

  async readText(path: string, limit = 256 * 1024): Promise<string> {
    const content = await this.call<Buffer>('readFile', path)
    return content.subarray(0, limit).toString('utf8')
  }

  /** 读取完整原始字节；上限与文档分类由主进程文件规则统一把关。 */
  async readBytes(path: string): Promise<Buffer> {
    return await this.call<Buffer>('readFile', path)
  }

  async writeText(path: string, content: string): Promise<void> {
    await this.call<void>('writeFile', path, Buffer.from(content, 'utf8'))
  }

  async mkdir(path: string): Promise<void> {
    await this.call<void>('mkdir', path)
  }

  async rename(from: string, to: string): Promise<void> {
    await this.call<void>('rename', from, to)
  }

  async remove(path: string): Promise<void> {
    await this.call<void>('unlink', path)
  }

  async removeTree(path: string): Promise<void> {
    if (!path.startsWith('/')) throw new SftpError('E_SFTP_FAILURE', `不是绝对路径：${path}`)
    if (posix.normalize(path) === '/') {
      throw new SftpError('E_SFTP_FAILURE', '不能删除文件系统根目录')
    }
    if ((await this.lstat(path)).type !== 'dir') {
      throw new SftpError('E_SFTP_FAILURE', `不是目录：${path}`)
    }
    if (posix.normalize(await this.call<string>('realpath', path)) === '/') {
      throw new SftpError('E_SFTP_FAILURE', '不能删除文件系统根目录')
    }
    const typeOf = (type: RemoteEntry['type']): RemoveEntryType =>
      type === 'dir' ? 'dir' : type === 'file' ? 'file' : 'other'
    const fs: RemoveFs = {
      lstat: async (target) => typeOf((await this.lstat(target)).type),
      list: async (target) =>
        (await this.listDir(target)).map((entry) => ({ path: entry.path, type: typeOf(entry.type) })),
      unlink: (target) => this.remove(target),
      rmdir: (target) => this.call<void>('rmdir', target),
    }
    await removeTree(fs, path)
  }

  /** 上传：本地文件 → 远端路径，边传边回报进度；signal 中止时抛 E_SFTP_CANCELLED。 */
  async upload(
    localPath: string,
    remotePath: string,
    onProgress?: (transferred: number, total: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const total = (await statLocal(localPath)).size
    let transferred = 0
    const source = createReadStream(localPath)
    source.on('data', (chunk: string | Buffer) => {
      transferred += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length
      onProgress?.(transferred, total)
    })
    try {
      await pipeline(source, this.sftp.createWriteStream(remotePath), { signal })
      onProgress?.(total, total)
    } catch (error) {
      if (isAbortError(error)) {
        source.destroy()
        throw new SftpError('E_SFTP_CANCELLED', '传输已取消')
      }
      // Node 本地读取错误的 code 是字符串（如 EACCES/EISDIR），不能拿去映射 SFTP 状态码。
      if (typeof (error as { code?: unknown }).code === 'string') throw error
      throw new SftpError(mapSftpErrorCode((error as { code?: number }).code), (error as Error).message)
    }
  }

  /** 下载：远端文件 → 本地路径，边传边回报进度；signal 中止时抛 E_SFTP_CANCELLED。 */
  async download(
    remotePath: string,
    localPath: string,
    onProgress?: (transferred: number, total: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const entry = await this.stat(remotePath)
    let transferred = 0
    const source = this.sftp.createReadStream(remotePath)
    source.on('data', (chunk: string | Buffer) => {
      transferred += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length
      onProgress?.(transferred, entry.size)
    })
    try {
      await pipeline(source, createWriteStream(localPath), { signal })
      onProgress?.(entry.size, entry.size)
    } catch (error) {
      if (isAbortError(error)) {
        source.destroy()
        throw new SftpError('E_SFTP_CANCELLED', '传输已取消')
      }
      throw new SftpError(mapSftpErrorCode((error as { code?: number }).code), (error as Error).message)
    }
  }

  /** 直接写字节：拖拽上传用，绕开渲染进程拿不到本地路径的限制。 */
  async writeBytes(remotePath: string, data: Buffer): Promise<void> {
    await this.call<void>('writeFile', remotePath, data)
  }

  close(): void {
    try {
      this.sftp.end()
    } catch {
      // 连接已断时 sftp 通道可能已关闭。
    }
  }

  private call<T>(method: string, ...args: unknown[]): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const target = this.sftp as unknown as Record<string, (...params: unknown[]) => void>
      const fn = target[method]
      if (typeof fn !== 'function') {
        reject(new SftpError('E_SFTP_UNSUPPORTED', `SFTP 不支持 ${method}`))
        return
      }
      fn.call(this.sftp, ...args, (error: { code?: number; message?: string } | undefined, result: T) => {
        if (error) {
          reject(new SftpError(mapSftpErrorCode(error.code), error.message ?? `${method} 失败`))
          return
        }
        resolve(result)
      })
    })
  }
}
