import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  homeDir,
  isFilesystemRoot,
  listDir,
  LocalFsError,
  mkdir as localMkdir,
  remove,
  rename,
  toLocalFsError,
  writeFile as localWriteFile,
} from '../../src/main/localfs'

const dirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cmdpower-localfs-'))
  dirs.push(dir)
  return dir
}

/** `name/` 建目录，其余建文件；内容为 null 时写空串。 */
async function makeTempTree(tree: Record<string, string | null>): Promise<string> {
  const root = await tempDir()
  for (const [name, content] of Object.entries(tree)) {
    if (name.endsWith('/')) await mkdir(join(root, name.slice(0, -1)))
    else await writeFile(join(root, name), content ?? '')
  }
  return root
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('listDir', () => {
  it('按 目录优先/名称 排序，并带出类型、大小与绝对路径', async () => {
    // z-dir 排在名称更小的文件之后，只有「目录优先」才能得到这个顺序。
    const root = await makeTempTree({ 'z-dir/': null, 'a.txt': 'x', 'm.txt': 'yy' })

    const entries = await listDir(root)

    expect(entries.map((entry) => entry.name)).toEqual(['z-dir', 'a.txt', 'm.txt'])
    expect(entries[0]).toMatchObject({ type: 'dir', path: join(root, 'z-dir'), isHidden: false })
    expect(entries[1]).toMatchObject({ type: 'file', path: join(root, 'a.txt'), size: 1 })
    expect(entries[2]?.size).toBe(2)
    expect(entries[1]?.mtime).toBeGreaterThan(0)
  })

  it('点前缀条目视为隐藏，普通条目不是', async () => {
    const root = await makeTempTree({ '.env': 'x', 'visible.txt': 'y' })

    const byName = new Map((await listDir(root)).map((entry) => [entry.name, entry]))

    expect(byName.get('.env')?.isHidden).toBe(true)
    expect(byName.get('visible.txt')?.isHidden).toBe(false)
  })

  it('相对路径、空路径与含 \\0 的路径都被拒绝', async () => {
    await expect(listDir('relative/dir')).rejects.toMatchObject({ code: 'E_LOCALFS_PATH' })
    await expect(listDir('')).rejects.toMatchObject({ code: 'E_LOCALFS_PATH' })
    await expect(listDir(join(tmpdir(), 'a\0b'))).rejects.toMatchObject({ code: 'E_LOCALFS_PATH' })
  })

  it('不存在的路径报 E_LOCALFS_MISSING', async () => {
    const root = await tempDir()

    await expect(listDir(join(root, 'nope'))).rejects.toMatchObject({ code: 'E_LOCALFS_MISSING' })
  })

  it('路径是文件时报 E_LOCALFS_TYPE', async () => {
    const root = await makeTempTree({ 'f.txt': 'x' })

    await expect(listDir(join(root, 'f.txt'))).rejects.toMatchObject({ code: 'E_LOCALFS_TYPE' })
  })
})

describe('mkdir / rename', () => {
  it('mkdir 建立目录，rename 改名', async () => {
    const root = await tempDir()
    await localMkdir(join(root, 'dir'))

    expect((await stat(join(root, 'dir'))).isDirectory()).toBe(true)

    await writeFile(join(root, 'dir', 'a.txt'), 'x')
    await rename(join(root, 'dir', 'a.txt'), join(root, 'dir', 'b.txt'))

    expect((await listDir(join(root, 'dir'))).map((entry) => entry.name)).toEqual(['b.txt'])
  })

  it('mkdir / rename 也校验绝对路径', async () => {
    await expect(localMkdir('relative')).rejects.toMatchObject({ code: 'E_LOCALFS_PATH' })
    await expect(rename('relative', join(tmpdir(), 'x'))).rejects.toMatchObject({ code: 'E_LOCALFS_PATH' })
    await expect(rename(join(tmpdir(), 'x'), 'relative')).rejects.toMatchObject({ code: 'E_LOCALFS_PATH' })
  })
})

describe('writeFile', () => {
  it('新建空文件并出现在列表里', async () => {
    const root = await tempDir()

    await localWriteFile(join(root, 'new.txt'))

    expect((await listDir(root)).map((entry) => entry.name)).toEqual(['new.txt'])
    expect((await stat(join(root, 'new.txt'))).size).toBe(0)
  })

  it('重名时报 E_LOCALFS_EXISTS，不覆盖已有内容', async () => {
    const root = await makeTempTree({ 'keep.txt': 'original' })

    await expect(localWriteFile(join(root, 'keep.txt'))).rejects.toMatchObject({ code: 'E_LOCALFS_EXISTS' })
    expect(await readFile(join(root, 'keep.txt'), 'utf8')).toBe('original')
  })

  it('校验绝对路径，父目录不存在时报 MISSING', async () => {
    await expect(localWriteFile('relative.txt')).rejects.toMatchObject({ code: 'E_LOCALFS_PATH' })
    await expect(localWriteFile(join(tmpdir(), 'cmdpower-missing-dir', 'a.txt'))).rejects.toMatchObject({
      code: 'E_LOCALFS_MISSING',
    })
  })
})

describe('remove', () => {
  it('kind 与实际类型不符时拒绝', async () => {
    const root = await makeTempTree({ 'f.txt': 'x', 'd/': null })

    await expect(remove(join(root, 'f.txt'), 'dir')).rejects.toMatchObject({ code: 'E_LOCALFS_TYPE' })
    await expect(remove(join(root, 'd'), 'file')).rejects.toMatchObject({ code: 'E_LOCALFS_TYPE' })
  })

  it('按 kind 删除文件与空目录', async () => {
    const root = await makeTempTree({ 'f.txt': 'x', 'd/': null })

    await remove(join(root, 'f.txt'), 'file')
    await remove(join(root, 'd'), 'dir')

    expect(await listDir(root)).toEqual([])
  })

  it('递归删除非空目录，包括隐藏项、空子目录与深层内容', async () => {
    const root = await makeTempTree({ 'keep.txt': 'keep' })
    const tree = join(root, 'tree')
    await mkdir(join(tree, 'sub', 'empty'), { recursive: true })
    await writeFile(join(tree, '.hidden'), 'hidden')
    await writeFile(join(tree, 'sub', 'deep.txt'), 'deep')

    await remove(tree, 'dir')

    expect(await listDir(root)).toMatchObject([{ name: 'keep.txt' }])
    await expect(stat(tree)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('删除目录时只删目录联接或链接本身，不进入它指向的目标', async () => {
    const root = await tempDir()
    const tree = join(root, 'tree')
    const outside = join(root, 'outside')
    await mkdir(tree)
    await mkdir(outside)
    await writeFile(join(outside, 'keep.txt'), 'must-survive')
    await symlink(outside, join(tree, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')

    await remove(tree, 'dir')

    expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('must-survive')
  })

  it('拒绝删除文件系统根目录', async () => {
    const driveRoot = parse(tmpdir()).root

    await expect(remove(driveRoot, 'dir')).rejects.toMatchObject({
      code: 'E_LOCALFS_PATH',
      message: expect.stringMatching(/根目录/),
    })
  })

  it('根路径判定覆盖 Windows 扩展 UNC 与盘符根，但不误判其子目录', () => {
    if (process.platform !== 'win32') return

    expect(isFilesystemRoot('\\\\?\\UNC\\server\\share\\')).toBe(true)
    expect(isFilesystemRoot('\\\\?\\C:\\')).toBe(true)
    expect(isFilesystemRoot('\\\\?\\UNC\\server\\share\\folder')).toBe(false)
  })

  it('缺失路径报 E_LOCALFS_MISSING', async () => {
    const root = await tempDir()

    await expect(remove(join(root, 'nope'), 'file')).rejects.toMatchObject({ code: 'E_LOCALFS_MISSING' })
  })
})

describe('homeDir', () => {
  it('返回本机主目录', () => {
    expect(homeDir()).toBe(homedir())
  })
})

describe('toLocalFsError', () => {
  /** 不依赖真实 ACL/chmod：直接构造 Node 同形状的 errno 错误。 */
  const errnoError = (code: string, message: string): Error => Object.assign(new Error(message), { code })

  it('EACCES / EPERM 映射为 E_LOCALFS_DENIED 并保留原始 message', () => {
    for (const code of ['EACCES', 'EPERM']) {
      const message = `${code}: permission denied, scandir '/root/secret'`
      const mapped = toLocalFsError(errnoError(code, message))

      expect(mapped).toBeInstanceOf(LocalFsError)
      expect(mapped.code).toBe('E_LOCALFS_DENIED')
      expect(mapped.message).toBe(message)
    }
  })

  it('ENOENT / EEXIST 仍分别映射为 E_LOCALFS_MISSING / E_LOCALFS_EXISTS', () => {
    expect(toLocalFsError(errnoError('ENOENT', 'no such file')).code).toBe('E_LOCALFS_MISSING')
    expect(toLocalFsError(errnoError('EEXIST', 'file exists')).code).toBe('E_LOCALFS_EXISTS')
  })

  it('未知 errno 与非 Error 异常落为 E_LOCALFS_PATH', () => {
    const unknown = toLocalFsError(errnoError('EINVAL', 'invalid argument'))
    expect(unknown).toBeInstanceOf(LocalFsError)
    expect(unknown.code).toBe('E_LOCALFS_PATH')
    expect(unknown.message).toBe('invalid argument')

    const plain = toLocalFsError('boom')
    expect(plain.code).toBe('E_LOCALFS_PATH')
    expect(plain.message).toBe('boom')
  })

  it('已包装的 LocalFsError 原样透传（同一实例，不重新映射）', () => {
    const wrapped = new LocalFsError('E_LOCALFS_TYPE', '不是目录：/tmp/a')
    expect(toLocalFsError(wrapped)).toBe(wrapped)

    const denied = new LocalFsError('E_LOCALFS_DENIED', 'permission denied')
    expect(toLocalFsError(denied)).toBe(denied)
  })
})
