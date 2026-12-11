import { describe, expect, it, vi } from 'vitest'
import type { TreeEntry } from '../../src/renderer/src/files/source'

// 搜索骨架只吃一个 list 函数，单测不经过 IPC：这里只给远端 adapter 的接线测试备桩。
const { listDir } = vi.hoisted(() => ({ listDir: vi.fn() }))
vi.mock('../../src/renderer/src/api', () => ({ api: { listDir }, transferApi: {} }))

const { SEARCH_LIMITS, SEARCH_MAX_DEPTH, SEARCH_MAX_RESULTS, searchTree } = await import(
  '../../src/renderer/src/files/search'
)

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

const dir = (path: string): TreeEntry => ({ name: nameOf(path), path, type: 'dir', isHidden: false })
const file = (path: string, size = 1): TreeEntry => ({ name: nameOf(path), path, type: 'file', isHidden: false, size })

/** 用「路径 → 子项」的普通对象造一棵假树，返回 list 函数与被调用路径。 */
function fakeTree(tree: Record<string, TreeEntry[]>): {
  list: (path: string) => Promise<TreeEntry[]>
  calls: string[]
} {
  const calls: string[] = []
  return {
    calls,
    list: async (path) => {
      calls.push(path)
      const entries = tree[path]
      if (!entries) throw new Error(`不存在：${path}`)
      return entries
    },
  }
}

const signal = (): AbortSignal => new AbortController().signal

describe('searchTree：递归搜索骨架', () => {
  it('上限常量为深度 8、条数 500', () => {
    expect(SEARCH_MAX_DEPTH).toBe(8)
    expect(SEARCH_MAX_RESULTS).toBe(500)
    expect(SEARCH_LIMITS).toEqual({ maxDepth: 8, maxResults: 500 })
  })

  it('空查询不发起任何读取', async () => {
    const { list, calls } = fakeTree({ '/': [file('/a.txt')] })
    await expect(searchTree(list, '/', '   ', signal())).resolves.toEqual({ entries: [], reason: 'complete' })
    expect(calls).toEqual([])
  })

  it('大小写不敏感地按文件名包含匹配，目录与文件都算命中', async () => {
    const { list } = fakeTree({
      '/': [dir('/Needle-src'), file('/needle.txt'), file('/other.txt')],
      '/Needle-src': [dir('/Needle-src/Deep'), file('/Needle-src/deep-NEEDLE.ts')],
      '/Needle-src/Deep': [],
    })
    const outcome = await searchTree(list, '/', 'NEEDLE', signal())
    expect(outcome.reason).toBe('complete')
    expect(outcome.entries.map((entry) => entry.path)).toEqual([
      '/Needle-src',
      '/needle.txt',
      '/Needle-src/deep-NEEDLE.ts',
    ])
  })

  it('只从 prefix 开始递归，不越界', async () => {
    const { list, calls } = fakeTree({
      '/project': [file('/project/needle.txt')],
      '/': [file('/needle-at-root.txt')],
    })
    const outcome = await searchTree(list, '/project', 'needle', signal())
    expect(outcome.entries.map((entry) => entry.path)).toEqual(['/project/needle.txt'])
    expect(calls).toEqual(['/project'])
  })

  it('达到条数上限立即停止并报告 limit', async () => {
    const { list } = fakeTree({ '/': [file('/a.txt'), file('/b.txt'), file('/c.txt'), file('/d.txt')] })
    const outcome = await searchTree(list, '/', 'txt', signal(), { maxDepth: 8, maxResults: 3 })
    expect(outcome.entries.map((entry) => entry.path)).toEqual(['/a.txt', '/b.txt', '/c.txt'])
    expect(outcome.reason).toBe('limit')
  })

  it('默认 500 条上限：命中更多时截断到 500', async () => {
    const hits = Array.from({ length: 600 }, (_, index) => file(`/hit-${index}.txt`))
    const { list } = fakeTree({ '/': hits })
    const outcome = await searchTree(list, '/', 'hit-', signal())
    expect(outcome.entries).toHaveLength(500)
    expect(outcome.reason).toBe('limit')
  })

  it('深度上限 8：第 8 层文件命中，第 9 层不再进入', async () => {
    const tree: Record<string, TreeEntry[]> = {}
    let current = ''
    for (let depth = 1; depth <= 8; depth += 1) {
      const child = `${current}/d${depth}`
      tree[current || '/'] = [...(tree[current || '/'] ?? []), dir(child)]
      current = child
    }
    // current 是第 8 层目录：它为空的子项不会被读；它的父目录里放第 8 层文件。
    tree['/d1/d2/d3/d4/d5/d6/d7'] = [
      ...tree['/d1/d2/d3/d4/d5/d6/d7']!,
      file('/d1/d2/d3/d4/d5/d6/d7/needle-8.txt'),
    ]
    tree['/d1/d2/d3/d4/d5/d6/d7/d8'] = [file('/d1/d2/d3/d4/d5/d6/d7/d8/needle-9.txt')]
    const { list, calls } = fakeTree(tree)

    const outcome = await searchTree(list, '/', 'needle', signal())
    expect(outcome.entries.map((entry) => entry.path)).toEqual(['/d1/d2/d3/d4/d5/d6/d7/needle-8.txt'])
    expect(calls).not.toContain('/d1/d2/d3/d4/d5/d6/d7/d8')
    expect(outcome.reason).toBe('depth')
  })

  it('取消后保留已得结果并停止继续读取', async () => {
    const controller = new AbortController()
    const calls: string[] = []
    const list = async (path: string): Promise<TreeEntry[]> => {
      calls.push(path)
      if (path === '/') return [dir('/a'), dir('/b'), dir('/c')]
      // /b 的读取过程中触发取消：/a 的命中必须留下，/c 不应再被读取。
      if (path === '/b') {
        controller.abort()
        return [file('/b/needle-b.txt')]
      }
      return [file(`${path}/needle.txt`)]
    }

    const outcome = await searchTree(list, '/', 'needle', controller.signal)
    expect(outcome.reason).toBe('cancelled')
    expect(outcome.entries.map((entry) => entry.path)).toEqual(['/a/needle.txt'])
    expect(calls).toEqual(['/', '/a', '/b'])
  })

  it('单层读取失败跳过该层，其它层照常', async () => {
    const { list } = fakeTree({
      '/': [dir('/a'), dir('/broken'), dir('/b')],
      '/a': [file('/a/needle.txt')],
      '/b': [file('/b/needle.txt')],
    })
    const outcome = await searchTree(list, '/', 'needle', signal())
    expect(outcome.entries.map((entry) => entry.path)).toEqual(['/a/needle.txt', '/b/needle.txt'])
    expect(outcome.reason).toBe('complete')
  })

  it('根目录读取失败返回空结果而不是抛错', async () => {
    const outcome = await searchTree(async () => {
      throw new Error('无权限')
    }, '/root', 'needle', signal())
    expect(outcome).toEqual({ entries: [], reason: 'complete' })
  })
})

describe('createRemoteSource.search：远端递归搜索接线', () => {
  it('复用 api.listDir 逐层读取，返回命中的 TreeEntry', async () => {
    const remote = (path: string, type: 'dir' | 'file'): Record<string, unknown> => ({
      name: nameOf(path),
      path,
      type,
      size: type === 'file' ? 4 : 0,
      mode: type === 'dir' ? 0o755 : 0o644,
      mtime: 0,
      isHidden: false,
    })
    listDir.mockImplementation(async (_sessionId: string, path: string) => {
      if (path === '/') return [remote('/src', 'dir'), remote('/readme.md', 'file')]
      if (path === '/src') return [remote('/src/needle.ts', 'file')]
      throw new Error(`不存在：${path}`)
    })
    const { createRemoteSource } = await import('../../src/renderer/src/files/source')
    const source = createRemoteSource({ sessionId: 's1' })
    const search = source.search
    if (!search) throw new Error('远端数据源应当实现 search')
    const entries = await search(source.root, 'needle', signal())
    expect(entries.map((entry) => entry.path)).toEqual(['/src/needle.ts'])
    expect(listDir).toHaveBeenCalledWith('s1', '/')
    expect(listDir).toHaveBeenCalledWith('s1', '/src')
  })
})
