import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connectHost } from '../../src/main/ssh/connect'
import { describeEntry, mapSftpErrorCode, RemoteFs } from '../../src/main/ssh/sftp'
import type { TestServer } from '../fixtures/ssh-server'
import { startTestSshServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'
import {
  createHostHarness,
  disposeHostHarness,
  passwordRequest,
  type HostHarness,
} from '../helpers/host-harness'

const servers: TestServer[] = []
const harnesses: HostHarness[] = []
const dirs: string[] = []

function createVfs(): VirtualFs {
  return new VirtualFs(
    {
      '/etc': 'dir',
      '/etc/motd': 'hello cmdpower\n',
      '/var': 'dir',
      '/var/log': 'dir',
      '/var/log/syslog': 'line-1\nline-2\n',
      '/root-only': 'dir',
      '/root-only/secret.txt': 'no access',
    },
    { readOnlyPrefixes: ['/root-only'] },
  )
}

async function openRemoteFs(
  sftp = createVfs(),
): Promise<{ server: TestServer; fs: RemoteFs; harness: HostHarness }> {
  const server = await startTestSshServer({ sftp })
  servers.push(server)
  const harness = await createHostHarness()
  harnesses.push(harness)
  const connection = await connectHost(passwordRequest(server, harness))
  const fs = await RemoteFs.open(connection)
  return { server, fs, harness }
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
  await Promise.all(harnesses.splice(0).map((harness) => disposeHostHarness(harness)))
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('SFTP 错误码映射', () => {
  it('把协议状态码映射成稳定错误码', () => {
    expect(mapSftpErrorCode(2)).toBe('E_SFTP_NOT_FOUND')
    expect(mapSftpErrorCode(3)).toBe('E_SFTP_PERMISSION')
    expect(mapSftpErrorCode(4)).toBe('E_SFTP_FAILURE')
    expect(mapSftpErrorCode(8)).toBe('E_SFTP_UNSUPPORTED')
    expect(mapSftpErrorCode(undefined)).toBe('E_SFTP_UNKNOWN')
  })
})

describe('describeEntry', () => {
  it('按 mode 的类型位判断目录/文件/链接', () => {
    expect(describeEntry('/etc', 'motd', { mode: 0o100644, size: 12 }).type).toBe('file')
    expect(describeEntry('/etc', 'conf.d', { mode: 0o040755 }).type).toBe('dir')
    expect(describeEntry('/etc', 'link', { mode: 0o120777 }).type).toBe('symlink')
    expect(describeEntry('/etc', 'socket', { mode: 0o140000 }).type).toBe('other')
  })

  it('拼出绝对路径并标记隐藏文件', () => {
    expect(describeEntry('/', '.bashrc', { mode: 0o100644 })).toMatchObject({
      path: '/.bashrc',
      isHidden: true,
    })
    expect(describeEntry('/var/log', 'syslog', { mode: 0o100644 }).path).toBe('/var/log/syslog')
  })
})

describe('RemoteFs', () => {
  it('列目录时目录排在文件前面，并过滤 . 与 ..', async () => {
    const { fs } = await openRemoteFs()
    const entries = await fs.listDir('/var')
    expect(entries.map((entry) => [entry.name, entry.type])).toEqual([['log', 'dir']])

    const root = await fs.listDir('/')
    expect(root.map((entry) => entry.name)).toEqual(['etc', 'root-only', 'var'])
  })

  it('stat 给出大小、类型与时间', async () => {
    const { fs } = await openRemoteFs()
    const entry = await fs.stat('/etc/motd')
    expect(entry).toMatchObject({ name: 'motd', type: 'file', size: 'hello cmdpower\n'.length })
    expect(entry.mtime).toBeGreaterThan(0)
  })

  it('读取文本文件', async () => {
    const { fs } = await openRemoteFs()
    await expect(fs.readText('/etc/motd')).resolves.toBe('hello cmdpower\n')
  })

  it('建目录、写文件、改名、删除', async () => {
    const { fs } = await openRemoteFs()

    await fs.mkdir('/new')
    expect((await fs.listDir('/')).map((entry) => entry.name)).toContain('new')

    await fs.writeText('/new/a.txt', 'abc')
    await expect(fs.readText('/new/a.txt')).resolves.toBe('abc')

    await fs.rename('/new/a.txt', '/new/b.txt')
    expect((await fs.listDir('/new')).map((entry) => entry.name)).toEqual(['b.txt'])

    await fs.remove('/new/b.txt')
    expect(await fs.listDir('/new')).toEqual([])
  })

  it('removeTree 递归删除非空目录，包含隐藏文件与空目录', async () => {
    const { fs } = await openRemoteFs()
    await fs.mkdir('/tree')
    await fs.mkdir('/tree/sub')
    await fs.mkdir('/tree/sub/empty')
    await fs.writeText('/tree/.hidden', 'hidden')
    await fs.writeText('/tree/sub/deep.txt', 'deep')

    await fs.removeTree('/tree')

    expect((await fs.listDir('/')).map((entry) => entry.path)).not.toContain('/tree')
    expect(await fs.readText('/etc/motd')).toBe('hello cmdpower\n')
  })

  it('removeTree 失败立即停止，并带出实际失败路径与 SFTP 错误码', async () => {
    const vfs = new VirtualFs(
      {
        '/tree': 'dir',
        '/tree/first.txt': 'first',
        '/tree/locked.txt': 'locked',
        '/tree/tail.txt': 'tail',
      },
      { readOnlyPrefixes: ['/tree/locked.txt'] },
    )
    const { fs } = await openRemoteFs(vfs)

    await expect(fs.removeTree('/tree')).rejects.toMatchObject({
      path: '/tree/locked.txt',
      cause: { code: 'E_SFTP_PERMISSION' },
    })
    expect(vfs.get('/tree/first.txt')).toBeUndefined()
    expect(vfs.get('/tree/locked.txt')).toBeDefined()
    expect(vfs.get('/tree/tail.txt')).toBeDefined()
    expect(vfs.isDir('/tree')).toBe(true)
  })

  it('removeTree 拒绝删除文件系统根目录', async () => {
    const { fs } = await openRemoteFs()

    await expect(fs.removeTree('/')).rejects.toMatchObject({
      code: 'E_SFTP_FAILURE',
      message: expect.stringMatching(/根目录/),
    })
  })

  it('权限不足给出 E_SFTP_PERMISSION', async () => {
    const { fs } = await openRemoteFs()
    await expect(fs.listDir('/root-only')).rejects.toMatchObject({ code: 'E_SFTP_PERMISSION' })
  })

  it('路径不存在给出 E_SFTP_NOT_FOUND', async () => {
    const { fs } = await openRemoteFs()
    await expect(fs.listDir('/missing')).rejects.toMatchObject({ code: 'E_SFTP_NOT_FOUND' })
  })

  it('空目录返回空数组，不报错', async () => {
    const { fs } = await openRemoteFs()
    await fs.mkdir('/empty')
    await expect(fs.listDir('/empty')).resolves.toEqual([])
  })

  it('5000 项目录在 2 秒内枚举完，且条目不丢', async () => {
    const seed: Record<string, string> = { '/big': 'dir' }
    for (let index = 0; index < 5000; index += 1) seed[`/big/file-${index}.txt`] = 'x'

    const server = await startTestSshServer({ sftp: new VirtualFs(seed) })
    servers.push(server)
    const harness = await createHostHarness()
    harnesses.push(harness)
    const connection = await connectHost(passwordRequest(server, harness))
    const fs = await RemoteFs.open(connection)

    const startedAt = Date.now()
    const entries = await fs.listDir('/big')
    const elapsed = Date.now() - startedAt

    expect(entries).toHaveLength(5000)
    expect(entries[0]?.name).toBe('file-0.txt')
    expect(entries.at(-1)?.name).toBe('file-999.txt')
    expect(elapsed).toBeLessThan(2000)
  })

  it('上传与下载：进度回调推进到总大小，内容一致', async () => {
    const { fs } = await openRemoteFs()
    const localDir = await mkdtemp(join(tmpdir(), 'cmdpower-transfer-'))
    dirs.push(localDir)

    const payload = 'x'.repeat(200 * 1024)
    const localFile = join(localDir, 'upload.txt')
    await writeFile(localFile, payload, 'utf8')

    const uploadProgress: number[] = []
    await fs.upload(localFile, '/var/upload.txt', (transferred) => uploadProgress.push(transferred))
    expect(uploadProgress.length).toBeGreaterThan(0)
    expect(uploadProgress.at(-1)).toBe(payload.length)
    await expect(fs.readText('/var/upload.txt')).resolves.toBe(payload)

    const downloadTarget = join(localDir, 'download.txt')
    const downloadProgress: number[] = []
    await fs.download('/var/upload.txt', downloadTarget, (transferred) => downloadProgress.push(transferred))
    expect(downloadProgress.at(-1)).toBe(payload.length)
    await expect(readFile(downloadTarget, 'utf8')).resolves.toBe(payload)
  })

  it('传输可以被取消，错误码为 E_SFTP_CANCELLED', async () => {
    const { fs } = await openRemoteFs()
    const localDir = await mkdtemp(join(tmpdir(), 'cmdpower-cancel-'))
    dirs.push(localDir)

    const bigFile = join(localDir, 'big.bin')
    await writeFile(bigFile, Buffer.alloc(8 * 1024 * 1024, 1))

    const controller = new AbortController()
    const upload = fs.upload(bigFile, '/var/big.bin', () => controller.abort(), controller.signal)

    await expect(upload).rejects.toMatchObject({ code: 'E_SFTP_CANCELLED' })
  })
})
