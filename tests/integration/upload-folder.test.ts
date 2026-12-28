import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { uploadLocalPaths } from '../../src/main/fs/upload'
import { connectHost } from '../../src/main/ssh/connect'
import { RemoteFs } from '../../src/main/ssh/sftp'
import { VirtualFs } from '../fixtures/virtual-fs'
import { startTestSshServer, type TestServer } from '../fixtures/ssh-server'
import {
  createHostHarness,
  disposeHostHarness,
  passwordRequest,
  type HostHarness,
} from '../helpers/host-harness'

const servers: TestServer[] = []
const harnesses: HostHarness[] = []
const dirs: string[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
  await Promise.all(harnesses.splice(0).map((harness) => disposeHostHarness(harness)))
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('文件夹上传（真实 RemoteFs）', () => {
  it('经 SFTP 建目录、递归写文件，并保留隐藏文件与空目录', async () => {
    const localRoot = await mkdtemp(join(tmpdir(), 'cmdpower-upload-sftp-'))
    dirs.push(localRoot)
    const folder = join(localRoot, 'F')
    await mkdir(join(folder, 'sub', 'deep'), { recursive: true })
    await mkdir(join(folder, 'empty'), { recursive: true })
    await writeFile(join(folder, 'a.txt'), 'A', 'utf8')
    await writeFile(join(folder, 'sub', '.hidden'), 'H', 'utf8')
    await writeFile(join(folder, 'sub', 'deep', 'b.txt'), 'B', 'utf8')

    const vfs = new VirtualFs({ '/dst': 'dir', '/dst/keep.txt': 'keep' })
    const server = await startTestSshServer({ sftp: vfs })
    servers.push(server)
    const harness = await createHostHarness()
    harnesses.push(harness)
    const connection = await connectHost(passwordRequest(server, harness))
    const fs = await RemoteFs.open(connection)
    const progress: string[] = []

    const result = await uploadLocalPaths(fs, '/dst', [folder], 'overwrite', {
      onProgress: (name) => progress.push(name),
    })

    expect(result).toEqual({ skipped: [] })
    expect(vfs.get('/dst/F/a.txt')?.content.toString('utf8')).toBe('A')
    expect(vfs.get('/dst/F/sub/.hidden')?.content.toString('utf8')).toBe('H')
    expect(vfs.get('/dst/F/sub/deep/b.txt')?.content.toString('utf8')).toBe('B')
    expect(vfs.isDir('/dst/F/empty')).toBe(true)
    expect(vfs.get('/dst/keep.txt')?.content.toString('utf8')).toBe('keep')
    expect(new Set(progress)).toEqual(new Set(['F/a.txt', 'F/sub/.hidden', 'F/sub/deep/b.txt']))
    await expect(fs.upload(folder, '/dst/as-file')).rejects.toMatchObject({ code: 'EISDIR' })
    fs.close()
  })
})
