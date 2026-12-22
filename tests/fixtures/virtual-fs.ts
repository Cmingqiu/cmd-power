/** SFTP v3 协议常量（值来自协议规范，不依赖 ssh2 内部导出）。 */
const STATUS = {
  OK: 0,
  EOF: 1,
  NO_SUCH_FILE: 2,
  PERMISSION_DENIED: 3,
  FAILURE: 4,
  OP_UNSUPPORTED: 8,
} as const

const OPEN = {
  READ: 0x00000001,
  WRITE: 0x00000002,
  APPEND: 0x00000004,
  CREAT: 0x00000008,
  TRUNC: 0x00000010,
} as const

/**
 * 测试用的内存文件系统 + 最小 SFTP 子系统实现。
 * 只为覆盖 cmdpower 需要的操作：目录枚举、stat、读写、建目录、改名、删除。
 */

type Node = {
  type: 'dir' | 'file'
  content: Buffer
  mtime: number
  mode: number
}

export type VirtualFsOptions = {
  /** 这些前缀下的路径一律返回 PERMISSION_DENIED，用于测试权限错误。 */
  readOnlyPrefixes?: string[]
  /** 可选的 SFTP 写入延迟，用于观察「保存中」的交互锁。 */
  writeDelayMs?: number
  /** 可选的 SFTP 文件读取延迟，用于观察读取中关闭后丢弃晚到结果。 */
  readDelayMs?: number
}

export class VirtualFs {
  private readonly nodes = new Map<string, Node>()
  private readonly readOnlyPrefixes: string[]
  readonly writeDelayMs: number
  readonly readDelayMs: number

  constructor(seed: Record<string, string | 'dir'> = {}, options: VirtualFsOptions = {}) {
    this.readOnlyPrefixes = options.readOnlyPrefixes ?? []
    this.writeDelayMs = options.writeDelayMs ?? 0
    this.readDelayMs = options.readDelayMs ?? 0
    this.mkdir('/')
    for (const [path, value] of Object.entries(seed)) {
      if (value === 'dir') this.mkdir(path)
      else this.write(path, Buffer.from(value, 'utf8'))
    }
  }

  normalize(path: string): string {
    const parts: string[] = []
    for (const part of path.split('/')) {
      if (part === '' || part === '.') continue
      if (part === '..') parts.pop()
      else parts.push(part)
    }
    return `/${parts.join('/')}`
  }

  isDenied(path: string): boolean {
    const normalized = this.normalize(path)
    return this.readOnlyPrefixes.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`))
  }

  get(path: string): Node | undefined {
    return this.nodes.get(this.normalize(path))
  }

  isDir(path: string): boolean {
    return this.get(path)?.type === 'dir'
  }

  list(path: string): string[] {
    const normalized = this.normalize(path)
    const prefix = normalized === '/' ? '/' : `${normalized}/`
    const names: string[] = []
    for (const key of this.nodes.keys()) {
      if (key === normalized || !key.startsWith(prefix)) continue
      const rest = key.slice(prefix.length)
      if (!rest.includes('/')) names.push(rest)
    }
    return names.sort()
  }

  read(path: string): Buffer {
    return this.get(path)?.content ?? Buffer.alloc(0)
  }

  write(path: string, data: Buffer): void {
    const normalized = this.normalize(path)
    const existing = this.nodes.get(normalized)
    this.nodes.set(normalized, {
      type: 'file',
      content: data,
      mtime: 1_700_000_000,
      mode: existing?.mode ?? 0o644,
    })
  }

  mkdir(path: string): void {
    const normalized = this.normalize(path)
    if (this.nodes.has(normalized)) return
    this.nodes.set(normalized, { type: 'dir', content: Buffer.alloc(0), mtime: 1_700_000_000, mode: 0o755 })
  }

  remove(path: string): boolean {
    return this.nodes.delete(this.normalize(path))
  }

  rename(from: string, to: string): boolean {
    const source = this.normalize(from)
    const node = this.nodes.get(source)
    if (!node) return false
    this.nodes.delete(source)
    this.nodes.set(this.normalize(to), node)
    return true
  }

  attrs(path: string): {
    size: number
    mode: number
    mtime: number
    atime: number
    uid: number
    gid: number
  } | undefined {
    const node = this.get(path)
    if (!node) return undefined
    return {
      size: node.type === 'dir' ? 0 : node.content.length,
      // 带上文件类型位，客户端才能区分目录与普通文件。
      mode: node.type === 'dir' ? 0o040755 : 0o100644,
      mtime: node.mtime * 1000,
      atime: node.mtime * 1000,
      uid: 1000,
      gid: 1000,
    }
  }
}

type Handler = (...args: never[]) => void

type SftpServerLike = {
  on: (event: string, handler: Handler) => unknown
  status: (reqid: number, code: number) => void
  handle: (reqid: number, handle: Buffer) => void
  data: (reqid: number, data: Buffer) => void
  name: (reqid: number, names: unknown) => void
  attrs: (reqid: number, attrs: unknown) => void
}

type SftpHandle = { kind: 'dir'; path: string; index: number } | { kind: 'file'; path: string }

const READDIR_BATCH = 64

/** 把内存文件系统挂到 ssh2 的 sftp 会话上。 */
export function attachSftpServer(
  session: { on: (event: string, handler: (...args: never[]) => void) => unknown },
  vfs: VirtualFs,
): void {
  session.on('sftp', ((accept: () => unknown) => {
    const sftp = accept() as SftpServerLike
    const handles = new Map<number, SftpHandle>()
    let nextHandle = 1

    const statusSafe = (reqid: number, code: number): void => {
      try {
        sftp.status(reqid, code)
      } catch (error) {
        console.log('[vfs] status threw', code, error)
      }
    }
    const ok = (reqid: number): void => statusSafe(reqid, STATUS.OK)
    const fail = (reqid: number, code: number = STATUS.FAILURE): void => statusSafe(reqid, code)
    const handleFor = (handle: Buffer): SftpHandle | undefined =>
      handle.length === 4 ? handles.get(handle.readUInt32BE(0)) : undefined

    const register = (handle: SftpHandle): Buffer => {
      const buffer = Buffer.alloc(4)
      buffer.writeUInt32BE(nextHandle, 0)
      handles.set(nextHandle, handle)
      nextHandle += 1
      return buffer
    }

    sftp.on('REALPATH', ((reqid: number, path: string) => {
      if (vfs.isDenied(path)) return fail(reqid, STATUS.PERMISSION_DENIED)
      const normalized = vfs.normalize(path)
      if (!vfs.get(normalized)) return fail(reqid, STATUS.NO_SUCH_FILE)
      sftp.name(reqid, [{ filename: normalized, longname: normalized }])
    }) as Handler)

    sftp.on('STAT', ((reqid: number, path: string) => {
      if (vfs.isDenied(path)) return fail(reqid, STATUS.PERMISSION_DENIED)
      const attrs = vfs.attrs(path)
      if (!attrs) return fail(reqid, STATUS.NO_SUCH_FILE)
      sftp.attrs(reqid, attrs)
    }) as Handler)

    sftp.on('LSTAT', ((reqid: number, path: string) => {
      if (vfs.isDenied(path)) return fail(reqid, STATUS.PERMISSION_DENIED)
      const attrs = vfs.attrs(path)
      if (!attrs) return fail(reqid, STATUS.NO_SUCH_FILE)
      sftp.attrs(reqid, attrs)
    }) as Handler)

    sftp.on('OPENDIR', ((reqid: number, path: string) => {
      if (process.env['VFS_DEBUG']) console.log('[vfs] OPENDIR', reqid, path)
      if (vfs.isDenied(path)) return fail(reqid, STATUS.PERMISSION_DENIED)
      if (!vfs.isDir(path)) return fail(reqid, STATUS.NO_SUCH_FILE)
      sftp.handle(reqid, register({ kind: 'dir', path: vfs.normalize(path), index: 0 }))
    }) as Handler)

    sftp.on('READDIR', ((reqid: number, rawHandle: Buffer) => {
      if (process.env['VFS_DEBUG']) console.log('[vfs] READDIR', reqid)
      const handle = handleFor(rawHandle)
      if (!handle || handle.kind !== 'dir') return fail(reqid)
      if (vfs.isDenied(handle.path)) return fail(reqid, STATUS.PERMISSION_DENIED)
      const names = vfs.list(handle.path)
      if (handle.index >= names.length) return sftp.status(reqid, STATUS.EOF)
      const slice = names.slice(handle.index, handle.index + READDIR_BATCH)
      handle.index += slice.length
      sftp.name(
        reqid,
        slice.map((name) => {
          const childPath = handle.path === '/' ? `/${name}` : `${handle.path}/${name}`
          return { filename: name, longname: name, attrs: vfs.attrs(childPath) }
        }),
      )
    }) as Handler)

    sftp.on('OPEN', ((reqid: number, path: string, flags: number) => {
      if (vfs.isDenied(path)) return fail(reqid, STATUS.PERMISSION_DENIED)
      const normalized = vfs.normalize(path)
      const existing = vfs.get(normalized)
      const wantsWrite = (flags & OPEN.WRITE) !== 0 || (flags & OPEN.APPEND) !== 0
      if (!existing && !(flags & OPEN.CREAT)) return fail(reqid, STATUS.NO_SUCH_FILE)
      if (existing?.type === 'dir') return fail(reqid)
      if (!existing || (wantsWrite && flags & OPEN.TRUNC)) vfs.write(normalized, Buffer.alloc(0))
      sftp.handle(reqid, register({ kind: 'file', path: normalized }))
    }) as Handler)

    sftp.on('READ', (async (reqid: number, rawHandle: Buffer, offset: number, length: number) => {
      if (vfs.readDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, vfs.readDelayMs))
      const handle = handleFor(rawHandle)
      if (!handle || handle.kind !== 'file') return fail(reqid)
      const content = vfs.read(handle.path)
      if (offset >= content.length) return sftp.status(reqid, STATUS.EOF)
      sftp.data(reqid, content.subarray(offset, offset + length))
    }) as Handler)

    sftp.on('WRITE', (async (reqid: number, rawHandle: Buffer, offset: number, data: Buffer) => {
      if (vfs.writeDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, vfs.writeDelayMs))
      const handle = handleFor(rawHandle)
      if (!handle || handle.kind !== 'file') return fail(reqid)
      if (vfs.isDenied(handle.path)) return fail(reqid, STATUS.PERMISSION_DENIED)
      const current = vfs.read(handle.path)
      const next = Buffer.concat([current.subarray(0, offset), data, current.subarray(offset + data.length)])
      vfs.write(handle.path, next)
      ok(reqid)
    }) as Handler)

    sftp.on('CLOSE', ((reqid: number, rawHandle: Buffer) => {
      if (process.env['VFS_DEBUG']) console.log('[vfs] CLOSE', reqid)
      if (!handleFor(rawHandle)) return fail(reqid)
      handles.delete(rawHandle.readUInt32BE(0))
      ok(reqid)
    }) as Handler)

    sftp.on('MKDIR', ((reqid: number, path: string) => {
      if (vfs.isDenied(path)) return fail(reqid, STATUS.PERMISSION_DENIED)
      if (vfs.get(path)) return fail(reqid)
      vfs.mkdir(path)
      ok(reqid)
    }) as Handler)

    sftp.on('REMOVE', ((reqid: number, path: string) => {
      if (vfs.isDenied(path)) return fail(reqid, STATUS.PERMISSION_DENIED)
      const node = vfs.get(path)
      if (!node || node.type !== 'file') return fail(reqid, STATUS.NO_SUCH_FILE)
      vfs.remove(path)
      ok(reqid)
    }) as Handler)

    sftp.on('RMDIR', ((reqid: number, path: string) => {
      if (vfs.isDenied(path)) return fail(reqid, STATUS.PERMISSION_DENIED)
      if (!vfs.isDir(path)) return fail(reqid, STATUS.NO_SUCH_FILE)
      if (vfs.list(path).length > 0) return fail(reqid)
      vfs.remove(path)
      ok(reqid)
    }) as Handler)

    sftp.on('RENAME', ((reqid: number, from: string, to: string) => {
      if (vfs.isDenied(from) || vfs.isDenied(to)) return fail(reqid, STATUS.PERMISSION_DENIED)
      if (!vfs.rename(from, to)) return fail(reqid, STATUS.NO_SUCH_FILE)
      ok(reqid)
    }) as Handler)

    sftp.on('SETSTAT', ((reqid: number) => ok(reqid)) as Handler)
    sftp.on('FSETSTAT', ((reqid: number) => ok(reqid)) as Handler)
    sftp.on('FSTAT', ((reqid: number, rawHandle: Buffer) => {
      const handle = handleFor(rawHandle)
      if (!handle) return fail(reqid)
      const attrs = vfs.attrs(handle.path)
      if (!attrs) return fail(reqid, STATUS.NO_SUCH_FILE)
      sftp.attrs(reqid, attrs)
    }) as Handler)
  }) as Handler)
}
