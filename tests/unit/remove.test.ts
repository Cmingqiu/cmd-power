import { describe, expect, it } from 'vitest'
import { RemovePathError, removeTree, type RemoveFs } from '../../src/main/fs/remove'

describe('removeTree', () => {
  it('other 类型只删条目本身：不列它的内容，也不跟随目标', async () => {
    const unlinked: string[] = []
    const fs: RemoveFs = {
      async lstat() {
        return 'other'
      },
      async list() {
        throw new Error('不应进入链接目标')
      },
      async unlink(path) {
        unlinked.push(path)
      },
      async rmdir() {
        throw new Error('链接不能按目录删除')
      },
    }

    await removeTree(fs, '/tree/link')

    expect(unlinked).toEqual(['/tree/link'])
  })

  it('已成功删除部分条目后失败：停止后续删除、保留剩余项，并记录失败路径', async () => {
    const unlinked: string[] = []
    const denied = Object.assign(new Error('permission denied'), { code: 'EACCES' })
    const fs: RemoveFs = {
      async lstat(path) {
        if (path === '/tree/locked.txt') throw denied
        return path === '/tree' ? 'dir' : 'file'
      },
      async list() {
        return [
          { path: '/tree/first.txt', type: 'file' },
          { path: '/tree/locked.txt', type: 'file' },
          { path: '/tree/tail.txt', type: 'file' },
        ]
      },
      async unlink(path) {
        unlinked.push(path)
      },
      async rmdir() {
        throw new Error('失败后不应尝试删除父目录')
      },
    }

    await expect(removeTree(fs, '/tree')).rejects.toMatchObject({
      path: '/tree/locked.txt',
      cause: denied,
    })
    expect(unlinked).toEqual(['/tree/first.txt'])
  })

  it('某一项失败立即停止，并把实际出错路径与底层错误带出来', async () => {
    const unlinked: string[] = []
    const removedDirs: string[] = []
    const denied = Object.assign(new Error('permission denied'), { code: 'EACCES' })
    const fs: RemoveFs = {
      async lstat(path) {
        if (path === '/tree/sub/locked.txt') throw denied
        return path === '/tree' || path === '/tree/sub' ? 'dir' : 'file'
      },
      async list(path) {
        if (path === '/tree') {
          return [
            { path: '/tree/sub', type: 'dir' },
            { path: '/tree/tail.txt', type: 'file' },
          ]
        }
        if (path === '/tree/sub') {
          return [
            { path: '/tree/sub/locked.txt', type: 'file' },
            { path: '/tree/sub/after.txt', type: 'file' },
          ]
        }
        return []
      },
      async unlink(path) {
        unlinked.push(path)
      },
      async rmdir(path) {
        removedDirs.push(path)
      },
    }

    const caught = await removeTree(fs, '/tree').catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(RemovePathError)
    expect(caught).toMatchObject({ path: '/tree/sub/locked.txt', cause: denied })
    expect(unlinked).toEqual([])
    expect(removedDirs).toEqual([])
  })
})
