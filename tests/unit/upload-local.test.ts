import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SftpError, type RemoteEntryType } from '../../src/main/ssh/sftp'
import {
  checkUploadConflicts,
  uploadLocalPaths,
  type UploadRemote,
} from '../../src/main/fs/upload'

const dirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cmdpower-upload-'))
  dirs.push(dir)
  return dir
}

async function tempTree(tree: Record<string, string | null>): Promise<string> {
  const root = await tempDir()
  for (const [name, content] of Object.entries(tree)) {
    if (name.endsWith('/')) {
      await mkdir(join(root, name.slice(0, -1)), { recursive: true })
    } else {
      await mkdir(dirname(join(root, name)), { recursive: true })
      await writeFile(join(root, name), content ?? '', 'utf8')
    }
  }
  return root
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

/** 上传编排只依赖这三个远端能力；用内存远端验证遍历、冲突与错误行为。 */
class FakeRemote implements UploadRemote {
  readonly dirs = new Set<string>(['/'])
  readonly files = new Map<string, string>()
  readonly mkdirCalls: string[] = []
  readonly uploadCalls: string[] = []
  readonly uploadAttempts: string[] = []
  failAt: string | undefined
  rawFailAt: string | undefined

  seedDir(path: string): void {
    let current = ''
    for (const part of path.split('/').filter(Boolean)) {
      current += `/${part}`
      this.dirs.add(current)
    }
  }

  seedFile(path: string, content: string): void {
    this.seedDir(dirname(path).replaceAll('\\', '/'))
    this.files.set(path, content)
  }

  async listDir(path: string): Promise<{ name: string; type: RemoteEntryType }[]> {
    const prefix = path === '/' ? '/' : `${path}/`
    const entries = new Map<string, RemoteEntryType>()
    for (const dir of this.dirs) {
      if (!dir.startsWith(prefix) || dir === path) continue
      const rest = dir.slice(prefix.length)
      if (!rest.includes('/')) entries.set(rest, 'dir')
    }
    for (const file of this.files.keys()) {
      if (!file.startsWith(prefix)) continue
      const rest = file.slice(prefix.length)
      if (!rest.includes('/')) entries.set(rest, 'file')
    }
    return [...entries].map(([name, type]) => ({ name, type }))
  }

  async mkdir(path: string): Promise<void> {
    if (this.dirs.has(path) || this.files.has(path)) {
      throw new SftpError('E_SFTP_FAILURE', `mkdir ${path} failed`)
    }
    this.seedDir(path)
    this.mkdirCalls.push(path)
  }

  async upload(
    localPath: string,
    remotePath: string,
    onProgress?: (transferred: number, total: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    if (signal?.aborted) throw new SftpError('E_SFTP_CANCELLED', '传输已取消')
    this.uploadAttempts.push(remotePath)
    if (this.failAt === remotePath) throw new SftpError('E_SFTP_PERMISSION', 'Permission denied')
    if (this.rawFailAt === remotePath) throw Object.assign(new Error('read failed'), { code: 'EACCES' })
    const data = await readFile(localPath, 'utf8')
    this.files.set(remotePath, data)
    this.uploadCalls.push(remotePath)
    onProgress?.(data.length, data.length)
  }
}

describe('uploadLocalPaths', () => {
  it('保留所选文件夹自身及其层级，连隐藏文件、空目录与流式进度一起上传', async () => {
    const local = await tempTree({
      'F/a.txt': 'A',
      'F/empty/': null,
      'F/sub/.hidden': 'H',
      'F/sub/deep/b.txt': 'B',
    })
    const source = join(local, 'F')
    const remote = new FakeRemote()
    const progress: [string, number, number][] = []

    const result = await uploadLocalPaths(remote, '/dst', [source], 'overwrite', {
      onProgress: (name, transferred, total) => progress.push([name, transferred, total]),
    })

    expect(result).toEqual({ skipped: [] })
    expect([...remote.files]).toEqual([
      ['/dst/F/a.txt', 'A'],
      ['/dst/F/sub/.hidden', 'H'],
      ['/dst/F/sub/deep/b.txt', 'B'],
    ])
    expect(remote.dirs.has('/dst/F/empty')).toBe(true)
    expect(progress.at(-1)).toEqual(['F/sub/deep/b.txt', 1, 1])
  })

  it('顶层同名选「跳过」只跳过同名项，其他不冲突的项照常上传', async () => {
    const local = await tempTree({ 'note.txt': 'new', 'empty/': null })
    const remote = new FakeRemote()
    remote.seedFile('/dst/note.txt', 'old')

    const result = await uploadLocalPaths(
      remote,
      '/dst',
      [join(local, 'note.txt'), join(local, 'empty')],
      'skip',
    )

    expect(result).toEqual({ skipped: [] })
    expect(remote.uploadCalls).toEqual([])
    expect(remote.mkdirCalls).toEqual(['/dst/empty'])
    expect(remote.dirs.has('/dst/empty')).toBe(true)
    expect(remote.files.get('/dst/note.txt')).toBe('old')
  })

  it('顶层同名选「重命名」只改顶层项，原远端内容不动且内部结构保留', async () => {
    const local = await tempTree({ 'F/sub/a.txt': 'new', 'note.txt': 'new-note' })
    const remote = new FakeRemote()
    remote.seedFile('/dst/F/remote-only.txt', 'remote')
    remote.seedFile('/dst/note.txt', 'old-note')

    const result = await uploadLocalPaths(
      remote,
      '/dst',
      [join(local, 'F'), join(local, 'note.txt')],
      'rename',
    )

    expect(result).toEqual({ skipped: [] })
    expect(remote.files.get('/dst/F/remote-only.txt')).toBe('remote')
    expect(remote.files.has('/dst/F/sub/a.txt')).toBe(false)
    expect(remote.files.get('/dst/F-1/sub/a.txt')).toBe('new')
    expect(remote.files.get('/dst/note.txt')).toBe('old-note')
    expect(remote.files.get('/dst/note-1.txt')).toBe('new-note')
  })

  it('顶层同名目录选「覆盖」是递归合并：同名子文件覆盖，远端独有文件与目录保留', async () => {
    const local = await tempTree({
      'F/a.txt': 'local-a',
      'F/sub/b.txt': 'local-b',
      'F/sub/new.txt': 'added',
      'F/only-local/': null,
    })
    const remote = new FakeRemote()
    remote.seedFile('/dst/F/a.txt', 'old-a')
    remote.seedFile('/dst/F/keep.txt', 'keep')
    remote.seedFile('/dst/F/sub/b.txt', 'old-b')
    remote.seedFile('/dst/F/sub/keep-inner.txt', 'keep-inner')

    const result = await uploadLocalPaths(remote, '/dst', [join(local, 'F')], 'overwrite')

    expect(result).toEqual({ skipped: [] })
    expect(remote.files.get('/dst/F/a.txt')).toBe('local-a')
    expect(remote.files.get('/dst/F/keep.txt')).toBe('keep')
    expect(remote.files.get('/dst/F/sub/b.txt')).toBe('local-b')
    expect(remote.files.get('/dst/F/sub/keep-inner.txt')).toBe('keep-inner')
    expect(remote.files.get('/dst/F/sub/new.txt')).toBe('added')
    expect(remote.dirs.has('/dst/F/only-local')).toBe(true)
  })

  it('顶层同名普通文件选「覆盖」时替换内容', async () => {
    const local = await tempTree({ 'note.txt': 'new' })
    const remote = new FakeRemote()
    remote.seedFile('/dst/note.txt', 'old')

    await uploadLocalPaths(remote, '/dst', [join(local, 'note.txt')], 'overwrite')

    expect(remote.files.get('/dst/note.txt')).toBe('new')
    expect(remote.uploadCalls).toEqual(['/dst/note.txt'])
  })

  it('顶层同名但类型不同时拒绝覆盖，远端原项保持不动', async () => {
    const local = await tempTree({ 'F/a.txt': 'a', 'note.txt': 'file' })
    const remote = new FakeRemote()
    remote.seedFile('/dst/F', 'remote-file')
    remote.seedFile('/dst/note.txt/inside.txt', 'remote-inside')

    await expect(
      uploadLocalPaths(remote, '/dst', [join(local, 'F')], 'overwrite'),
    ).rejects.toMatchObject({ code: 'E_UPLOAD_TYPE_CONFLICT', path: 'F' })
    await expect(
      uploadLocalPaths(remote, '/dst', [join(local, 'note.txt')], 'overwrite'),
    ).rejects.toMatchObject({ code: 'E_UPLOAD_TYPE_CONFLICT', path: 'note.txt' })

    expect(remote.files.get('/dst/F')).toBe('remote-file')
    expect(remote.files.get('/dst/note.txt/inside.txt')).toBe('remote-inside')
    expect(remote.uploadAttempts).toEqual([])
    expect(remote.mkdirCalls).toEqual([])
  })

  it('合并时子路径类型不同就跳过该子项及其内容并继续，结果带出跳过路径', async () => {
    const local = await tempTree({
      'F/a.txt': 'new-a',
      'F/clash/inner.txt': 'do-not-upload',
      'F/filewhere.txt': 'do-not-override',
      'F/ok/b.txt': 'new-b',
    })
    const remote = new FakeRemote()
    remote.seedFile('/dst/F/a.txt', 'old-a')
    remote.seedFile('/dst/F/clash', 'remote-file')
    remote.seedFile('/dst/F/filewhere.txt/inside.txt', 'remote-inside')
    remote.seedFile('/dst/F/ok/keep.txt', 'keep')

    const result = await uploadLocalPaths(remote, '/dst', [join(local, 'F')], 'overwrite')

    expect(result.skipped).toEqual(['F/clash', 'F/filewhere.txt'])
    expect(remote.files.get('/dst/F/a.txt')).toBe('new-a')
    expect(remote.files.has('/dst/F/clash/inner.txt')).toBe(false)
    expect(remote.files.get('/dst/F/clash')).toBe('remote-file')
    expect(remote.files.has('/dst/F/filewhere.txt')).toBe(false)
    expect(remote.files.get('/dst/F/filewhere.txt/inside.txt')).toBe('remote-inside')
    expect(remote.files.get('/dst/F/ok/b.txt')).toBe('new-b')
    expect(remote.files.get('/dst/F/ok/keep.txt')).toBe('keep')
  })

  it('不跟随目录链接，链接不上传但其兄弟文件照常上传', async () => {
    const outside = await tempTree({ 'secret.txt': 'outside' })
    const local = await tempTree({ 'F/ok.txt': 'ok' })
    await symlink(
      join(outside),
      join(local, 'F', 'linked'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    const remote = new FakeRemote()

    const result = await uploadLocalPaths(remote, '/dst', [join(local, 'F')], 'overwrite')

    expect(result.skipped).toEqual(['F/linked'])
    expect(remote.files.get('/dst/F/ok.txt')).toBe('ok')
    expect(remote.files.has('/dst/F/linked/secret.txt')).toBe(false)
    expect(remote.dirs.has('/dst/F/linked')).toBe(false)
  })

  it('某个文件失败就停止后续上传并保留已传部分，错误带出错路径', async () => {
    const local = await tempTree({ 'F/a.txt': 'new-a', 'F/b.txt': 'new-b', 'F/c.txt': 'new-c' })
    const remote = new FakeRemote()
    remote.seedFile('/dst/F/a.txt', 'old-a')
    remote.seedFile('/dst/F/b.txt', 'old-b')
    remote.failAt = '/dst/F/b.txt'

    await expect(
      uploadLocalPaths(remote, '/dst', [join(local, 'F')], 'overwrite'),
    ).rejects.toMatchObject({ code: 'E_SFTP_PERMISSION', path: 'F/b.txt' })

    expect(remote.files.get('/dst/F/a.txt')).toBe('new-a')
    expect(remote.files.get('/dst/F/b.txt')).toBe('old-b')
    expect(remote.uploadAttempts).toEqual(['/dst/F/a.txt', '/dst/F/b.txt'])
  })

  it('取消后不再尝试后续文件', async () => {
    const local = await tempTree({ 'F/a.txt': 'a', 'F/b.txt': 'b' })
    const remote = new FakeRemote()
    const controller = new AbortController()

    await expect(
      uploadLocalPaths(remote, '/dst', [join(local, 'F')], 'overwrite', {
        signal: controller.signal,
        onProgress: (name) => {
          if (name === 'F/a.txt') controller.abort()
        },
      }),
    ).rejects.toMatchObject({ code: 'E_SFTP_CANCELLED' })

    expect(remote.uploadAttempts).toEqual(['/dst/F/a.txt'])
    expect(remote.files.has('/dst/F/a.txt')).toBe(true)
    expect(remote.files.has('/dst/F/b.txt')).toBe(false)
  })

  it('本地路径消失时报本地读取错误并带路径', async () => {
    const local = await tempDir()
    const remote = new FakeRemote()

    await expect(
      uploadLocalPaths(remote, '/dst', [join(local, 'missing.txt')], 'overwrite'),
    ).rejects.toMatchObject({ code: 'E_UPLOAD_LOCAL', path: 'missing.txt' })
  })

  it('读取本地文件流失败归为 E_UPLOAD_LOCAL 并带路径，不伪装成远端失败', async () => {
    const local = await tempTree({ 'F/a.txt': 'a', 'F/b.txt': 'b' })
    const remote = new FakeRemote()
    remote.rawFailAt = '/dst/F/b.txt'

    await expect(
      uploadLocalPaths(remote, '/dst', [join(local, 'F')], 'overwrite'),
    ).rejects.toMatchObject({ code: 'E_UPLOAD_LOCAL', path: 'F/b.txt' })
    expect(remote.files.has('/dst/F/a.txt')).toBe(true)
    expect(remote.files.has('/dst/F/b.txt')).toBe(false)
  })
})

describe('checkUploadConflicts', () => {
  it('按待上传项返回同名冲突，并标出本地与远端类型不同的项', async () => {
    const local = await tempTree({
      'file-match': 'x',
      'dir-match/': null,
      'local-dir-over-file/': null,
      'local-file-over-dir': 'x',
      'dir-over-link/': null,
      'dir-over-other/': null,
    })
    const remote = {
      listDir: async () => [
        { name: 'file-match', type: 'file' as const },
        { name: 'dir-match', type: 'dir' as const },
        { name: 'local-dir-over-file', type: 'file' as const },
        { name: 'local-file-over-dir', type: 'dir' as const },
        { name: 'dir-over-link', type: 'symlink' as const },
        { name: 'dir-over-other', type: 'other' as const },
        { name: 'byte-match', type: 'file' as const },
      ],
    }

    const conflicts = await checkUploadConflicts(remote, '/dst', [
      { localPath: join(local, 'file-match') },
      { localPath: join(local, 'dir-match') },
      { localPath: join(local, 'local-dir-over-file') },
      { localPath: join(local, 'local-file-over-dir') },
      { localPath: join(local, 'dir-over-link') },
      { localPath: join(local, 'dir-over-other') },
      { name: 'byte-match' },
      { name: 'missing-remote' },
    ])

    expect(conflicts).toEqual([
      { name: 'file-match', mismatch: false },
      { name: 'dir-match', mismatch: false },
      { name: 'local-dir-over-file', mismatch: true },
      { name: 'local-file-over-dir', mismatch: true },
      { name: 'dir-over-link', mismatch: true },
      { name: 'dir-over-other', mismatch: true },
      { name: 'byte-match', mismatch: false },
    ])
  })
})
