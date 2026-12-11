import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocalEntryDto } from '../../src/shared/ipc'

// 本地数据源只经由 api.localFs 访问主进程：单测在 node 里跑，把渲染层 api 模块换成桩。
const listDir = vi.fn()
const mkdir = vi.fn()
const rename = vi.fn()
const remove = vi.fn()
const homeDir = vi.fn()
vi.mock('../../src/renderer/src/api', () => ({
  api: { localFs: { listDir, mkdir, rename, remove, homeDir } },
}))

const { SEARCH_MAX_DEPTH, SEARCH_MAX_RESULTS, createLocalSource, matchesQuery, resolveLocalRoot, toLocalTreeEntry } =
  await import('../../src/renderer/src/files/source-local')

const entry = (over: Partial<LocalEntryDto>): LocalEntryDto => ({
  name: 'item',
  path: 'C:\\root\\item',
  type: 'file',
  size: 0,
  mtime: 0,
  isHidden: false,
  ...over,
})

const file = (dir: string, name: string): LocalEntryDto => entry({ name, path: `${dir}\\${name}` })
const dir = (parent: string, name: string): LocalEntryDto => entry({ name, path: `${parent}\\${name}`, type: 'dir' })

/** 用「目录 → 子项」表模拟本机文件系统：搜索的每一步都必须经过 listDir，借此观察遍历范围。 */
function useTree(tree: Record<string, LocalEntryDto[]>): void {
  listDir.mockImplementation(async (path: string) => {
    const entries = tree[path]
    if (!entries) throw new Error(`E_LOCALFS_MISSING：${path}`)
    return entries
  })
}

function makeSearch() {
  const search = createLocalSource({ root: 'C:\\r' }).search
  if (!search) throw new Error('本地数据源必须实现 search')
  return search
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('toLocalTreeEntry：LocalEntryDto → TreeEntry', () => {
  it('目录保留类型且不带 size', () => {
    expect(toLocalTreeEntry(entry({ name: 'docs', path: 'C:\\r\\docs', type: 'dir', size: 4096 }))).toEqual({
      name: 'docs',
      path: 'C:\\r\\docs',
      type: 'dir',
      isHidden: false,
    })
  })

  it('文件保留 size，隐藏位原样带出', () => {
    expect(toLocalTreeEntry(entry({ name: '.env', path: 'C:\\r\\.env', size: 6, isHidden: true }))).toEqual({
      name: '.env',
      path: 'C:\\r\\.env',
      type: 'file',
      isHidden: true,
      size: 6,
    })
  })

  it('other（符号链接等）不猜测类型、不带 size', () => {
    expect(toLocalTreeEntry(entry({ type: 'other', size: 99 }))).toEqual({
      name: 'item',
      path: 'C:\\root\\item',
      type: 'other',
      isHidden: false,
    })
  })

  it('git 标记由注入产生，适配器不生成', () => {
    expect(toLocalTreeEntry(entry({})).git).toBeUndefined()
  })
})

describe('createLocalSource', () => {
  it('根是传入的绝对路径、不支持传输（本机文件没有上传/下载语义）', () => {
    const source = createLocalSource({ root: 'D:\\work\\app' })
    expect(source.kind).toBe('local')
    expect(source.root).toBe('D:\\work\\app')
    expect(source.supportsTransfer).toBe(false)
  })

  it('list 走 localFs.listDir 并映射成 TreeEntry', async () => {
    listDir.mockResolvedValueOnce([dir('C:\\work', 'src'), entry({ name: 'readme.md', path: 'C:\\work\\readme.md', size: 12 })])

    await expect(createLocalSource({ root: 'C:\\work' }).list('C:\\work')).resolves.toEqual([
      { name: 'src', path: 'C:\\work\\src', type: 'dir', isHidden: false },
      { name: 'readme.md', path: 'C:\\work\\readme.md', type: 'file', isHidden: false, size: 12 },
    ])
    expect(listDir).toHaveBeenCalledWith('C:\\work')
  })

  it('mkdir / rename / remove 原样转给 localFs', async () => {
    const source = createLocalSource({ root: 'C:\\work' })

    await source.mkdir('C:\\work\\new')
    expect(mkdir).toHaveBeenCalledWith('C:\\work\\new')

    await source.rename('C:\\work\\a.txt', 'C:\\work\\b.txt')
    expect(rename).toHaveBeenCalledWith('C:\\work\\a.txt', 'C:\\work\\b.txt')

    await source.remove('C:\\work\\b.txt', 'file')
    expect(remove).toHaveBeenCalledWith('C:\\work\\b.txt', 'file')
  })
})

describe('resolveLocalRoot：本地面板的根', () => {
  it('优先用会话启动目录，不再问主进程，避免多一次 IPC', async () => {
    await expect(resolveLocalRoot('C:\\work\\app')).resolves.toBe('C:\\work\\app')
    expect(homeDir).not.toHaveBeenCalled()
  })

  it('没有启动目录（或为空）时降级到本机家目录', async () => {
    homeDir.mockResolvedValue('C:\\Users\\me')

    await expect(resolveLocalRoot(undefined)).resolves.toBe('C:\\Users\\me')
    await expect(resolveLocalRoot('')).resolves.toBe('C:\\Users\\me')
  })
})

describe('matchesQuery：大小写不敏感的包含匹配', () => {
  it('子串命中且忽略大小写', () => {
    expect(matchesQuery('README.MD', 'readme')).toBe(true)
    expect(matchesQuery('readme.md', 'README')).toBe(true)
    expect(matchesQuery('a.ts', 'b')).toBe(false)
  })

  it('空查询不命中：否则一次空搜索会走满整棵树', () => {
    expect(matchesQuery('a.txt', '')).toBe(false)
    expect(matchesQuery('a.txt', '   ')).toBe(false)
  })
})

describe('search：根内递归', () => {
  it('命中项带绝对路径，name 为相对搜索起点的路径', async () => {
    useTree({
      'C:\\r': [file('C:\\r', 'README.md'), dir('C:\\r', 'docs')],
      'C:\\r\\docs': [file('C:\\r\\docs', 'readme.MD'), file('C:\\r\\docs', 'other.txt')],
    })

    const results = await makeSearch()('C:\\r', 'readme', new AbortController().signal)

    expect(results.map((item) => item.name)).toEqual(['README.md', 'docs/readme.MD'])
    expect(results.map((item) => item.path)).toEqual(['C:\\r\\README.md', 'C:\\r\\docs\\readme.MD'])
    expect(results.every((item) => item.type === 'file')).toBe(true)
  })

  it('从子目录开始时名相对该子目录，且不扫描根的其他分支', async () => {
    useTree({
      'C:\\r': [dir('C:\\r', 'docs'), dir('C:\\r', 'assets')],
      'C:\\r\\docs': [file('C:\\r\\docs', 'guide.md')],
      'C:\\r\\assets': [file('C:\\r\\assets', 'guide.png')],
    })

    const results = await makeSearch()('C:\\r\\docs', 'guide', new AbortController().signal)

    expect(results.map((item) => item.name)).toEqual(['guide.md'])
    expect(listDir).not.toHaveBeenCalledWith('C:\\r\\assets')
  })

  it(`深度上限 ${SEARCH_MAX_DEPTH}：更深层的命中不返回，也不再读该层目录`, async () => {
    const tree: Record<string, LocalEntryDto[]> = { 'C:\\r': [] }
    let current = 'C:\\r'
    for (let depth = 1; depth <= 10; depth += 1) {
      const entries = tree[current]!
      entries.push(file(current, `hit-${depth}.txt`))
      if (depth === 10) break
      const child = `${current}\\d${depth}`
      entries.push(dir(current, `d${depth}`))
      tree[child] = []
      current = child
    }
    useTree(tree)

    const names = (await makeSearch()('C:\\r', 'hit', new AbortController().signal)).map((item) => item.name)

    // 根下条目算第 1 层，因此 hit-8 是最后一层可命中的；hit-9/hit-10 超出深度上限。
    expect(SEARCH_MAX_DEPTH).toBe(8)
    expect(names).toHaveLength(8)
    expect(names[0]).toBe('hit-1.txt')
    expect(names[7]).toBe('d1/d2/d3/d4/d5/d6/d7/hit-8.txt')
  })

  it(`条数上限 ${SEARCH_MAX_RESULTS}：集满即停，不继续读后续目录`, async () => {
    const files = Array.from({ length: SEARCH_MAX_RESULTS + 100 }, (_, index) =>
      file('C:\\r', `n-${String(index).padStart(3, '0')}.txt`),
    )
    useTree({ 'C:\\r': [...files, dir('C:\\r', 'later')] })

    const results = await makeSearch()('C:\\r', 'n-', new AbortController().signal)

    expect(results).toHaveLength(SEARCH_MAX_RESULTS)
    expect(listDir).toHaveBeenCalledTimes(1)
    expect(listDir).not.toHaveBeenCalledWith('C:\\r\\later')
  })

  it('取消后保留已得结果并返回，不抛错', async () => {
    const controller = new AbortController()
    const tree: Record<string, LocalEntryDto[]> = {
      'C:\\r': [file('C:\\r', 'hit-a.txt'), dir('C:\\r', 'sub')],
      'C:\\r\\sub': [file('C:\\r\\sub', 'hit-b.txt')],
    }
    listDir.mockImplementation(async (path: string) => {
      // 模拟用户在第一层读完、正要读子目录时按下取消。
      if (path === 'C:\\r\\sub') controller.abort()
      return tree[path] ?? []
    })

    const results = await makeSearch()('C:\\r', 'hit', controller.signal)

    expect(results.map((item) => item.name)).toEqual(['hit-a.txt'])
  })

  it('搜索前就已取消：不发起任何读取', async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(makeSearch()('C:\\r', 'a', controller.signal)).resolves.toEqual([])
    expect(listDir).not.toHaveBeenCalled()
  })

  it('单个目录不可读不中断搜索，其余分支照常命中', async () => {
    useTree({
      'C:\\r': [dir('C:\\r', 'broken'), file('C:\\r', 'hit.txt')],
    })

    const results = await makeSearch()('C:\\r', 'hit', new AbortController().signal)

    expect(results.map((item) => item.name)).toEqual(['hit.txt'])
  })

  it('搜索起点不可读时返回空结果而不是抛错', async () => {
    useTree({})

    await expect(makeSearch()('C:\\gone', 'a', new AbortController().signal)).resolves.toEqual([])
  })

  it('不进入 other 类型（符号链接/联接点可能成环）', async () => {
    useTree({
      'C:\\r': [entry({ name: 'link', path: 'C:\\r\\link', type: 'other' }), file('C:\\r', 'hit.txt')],
    })

    const results = await makeSearch()('C:\\r', 'hit', new AbortController().signal)

    expect(results.map((item) => item.name)).toEqual(['hit.txt'])
    expect(listDir).not.toHaveBeenCalledWith('C:\\r\\link')
  })

  it('空查询直接返回空结果，不读任何目录', async () => {
    useTree({ 'C:\\r': [file('C:\\r', 'hit.txt')] })

    await expect(makeSearch()('C:\\r', '   ', new AbortController().signal)).resolves.toEqual([])
    expect(listDir).not.toHaveBeenCalled()
  })
})
