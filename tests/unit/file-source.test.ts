import { describe, expect, it, vi } from 'vitest'
import type { RemoteEntryDto } from '../../src/shared/ipc'
import type { Tab } from '../../src/renderer/src/tabs'

// adapter 与「来源令牌」守卫都要在 node 里跑：把渲染层的 api 模块换成桩，
// 不引入主进程/preload，也不用 jsdom。
const listDir = vi.fn()
vi.mock('../../src/renderer/src/api', () => ({
  api: {
    listDir: (...args: unknown[]) => listDir(...args),
    mkdir: vi.fn(),
    rename: vi.fn(),
    remove: vi.fn(),
  },
  transferApi: {},
}))

const { createRemoteSource, toTreeEntry } = await import('../../src/renderer/src/files/source')
const { cwdChain, isRootPath, joinPath, parentOf, pathId, relativeTo, baseNameOf } = await import(
  '../../src/renderer/src/files/path'
)
const { gitMarkOf, paneInputFor, withGitMarks } = await import('../../src/renderer/src/files/pane-input')
const { createSourceGuard } = await import('../../src/renderer/src/files/guard')
const tabsModule = await import('../../src/renderer/src/tabs')
const { LOCAL_HOST } = tabsModule

const remoteEntry = (over: Partial<RemoteEntryDto>): RemoteEntryDto => ({
  name: 'entry',
  path: '/entry',
  type: 'file',
  size: 12,
  mode: 0o644,
  mtime: 0,
  isHidden: false,
  ...over,
})

const sshTab = (over: Partial<Tab> = {}): Tab => ({
  id: 't1',
  kind: 'ssh',
  host: { ...LOCAL_HOST, id: 'h1', name: 'prod-01' },
  title: 'prod-01',
  group: 'prod-01',
  status: 'connecting',
  ...over,
})

describe('toTreeEntry：RemoteEntryDto → TreeEntry', () => {
  it('目录保留类型、不带 size、隐藏位与路径原样', () => {
    expect(toTreeEntry(remoteEntry({ name: 'etc', path: '/etc', type: 'dir', isHidden: true }))).toEqual({
      name: 'etc',
      path: '/etc',
      type: 'dir',
      isHidden: true,
    })
  })

  it('文件保留 size', () => {
    expect(toTreeEntry(remoteEntry({ name: 'motd', path: '/etc/motd', size: 6 }))).toEqual({
      name: 'motd',
      path: '/etc/motd',
      type: 'file',
      isHidden: false,
      size: 6,
    })
  })

  it('符号链接归到 other（与本地源的类型集合对齐）', () => {
    expect(toTreeEntry(remoteEntry({ type: 'symlink' })).type).toBe('other')
  })

  it('git 字段由注入留空，适配器不产生标记', () => {
    expect(toTreeEntry(remoteEntry({})).git).toBeUndefined()
  })
})

describe('createRemoteSource', () => {
  it('根固定为 /、支持传输，list 映射成 TreeEntry', async () => {
    listDir.mockResolvedValueOnce([remoteEntry({ name: 'var', path: '/var', type: 'dir' })])
    const source = createRemoteSource({ sessionId: 's1' })
    expect(source.kind).toBe('remote')
    expect(source.root).toBe('/')
    expect(source.supportsTransfer).toBe(true)
    await expect(source.list('/')).resolves.toEqual([
      { name: 'var', path: '/var', type: 'dir', isHidden: false },
    ])
    expect(listDir).toHaveBeenCalledWith('s1', '/')
  })
})

describe('路径纯函数：POSIX 根', () => {
  it('parentOf 到根即停', () => {
    expect(parentOf('/var/log', '/')).toBe('/var')
    expect(parentOf('/var', '/')).toBe('/')
    expect(parentOf('/', '/')).toBe('/')
  })

  it('joinPath 不重复斜杠', () => {
    expect(joinPath('/', 'etc', '/')).toBe('/etc')
    expect(joinPath('/var/log', 'syslog', '/')).toBe('/var/log/syslog')
    expect(joinPath('/var/', 'log', '/')).toBe('/var/log')
  })

  it('relativeTo 给出 git 变更表的 POSIX 键', () => {
    expect(relativeTo('/var/log/syslog', '/')).toBe('var/log/syslog')
    expect(relativeTo('/', '/')).toBe('')
  })
})

describe('路径纯函数：Windows 本地根（Task 13 的本地数据源要用）', () => {
  it('盘符根是根，子路径不是', () => {
    expect(isRootPath('C:\\')).toBe(true)
    expect(isRootPath('C:')).toBe(true)
    expect(isRootPath('C:\\work')).toBe(false)
    expect(isRootPath('/')).toBe(true)
    expect(isRootPath('')).toBe(false)
  })

  it('parentOf 保持盘符根形态，不会截成 "C:"', () => {
    expect(parentOf('D:\\work\\app', 'D:\\work')).toBe('D:\\work')
    expect(parentOf('D:\\work', 'D:\\')).toBe('D:\\')
    expect(parentOf('D:\\', 'D:\\')).toBe('D:\\')
  })

  it('joinPath 用反斜杠并处理根上直接拼接', () => {
    expect(joinPath('D:\\', 'work', 'D:\\')).toBe('D:\\work')
    expect(joinPath('D:\\work', 'app', 'D:\\work')).toBe('D:\\work\\app')
  })

  it('cwdChain 以面板根（而非文件系统 /）开头，且大小写不敏感', () => {
    expect(cwdChain('D:\\work\\app\\src', 'D:\\work')).toEqual(['D:\\work', 'D:\\work\\app', 'D:\\work\\app\\src'])
    expect(cwdChain('d:\\WORK\\app', 'D:\\work')).toEqual(['D:\\work', 'D:\\work\\app'])
  })

  it('不在根下的路径不参与跟随', () => {
    expect(cwdChain('/home/user', 'D:\\work')).toEqual([])
    expect(cwdChain('D:\\work', 'D:\\work')).toEqual(['D:\\work'])
  })

  it('UNC 根与相对路径键', () => {
    expect(isRootPath('\\\\server\\share')).toBe(true)
    expect(parentOf('\\\\server\\share\\dir', '\\\\server\\share')).toBe('\\\\server\\share')
    expect(relativeTo('D:\\work\\src\\a.ts', 'D:\\work')).toBe('src/a.ts')
  })
})

describe('pathId / baseNameOf', () => {
  it('去掉盘符与分隔符，中文与空格保留', () => {
    expect(pathId('/var/log')).toBe('var-log')
    expect(pathId('/')).toBe('root')
    expect(pathId('D:\\my app\\数据')).toBe('D-my app-数据')
  })

  it('取路径末段（远端与拖动来的本地路径都适用）', () => {
    expect(baseNameOf('/var/log/syslog')).toBe('syslog')
    expect(baseNameOf('D:\\tmp\\a.txt')).toBe('a.txt')
  })
})

describe('paneInputFor：数据源按会话来源切换', () => {
  it('SSH 标签给出远端源、项目名与跟随目录', () => {
    const input = paneInputFor(sshTab({ sessionId: 's1', cwd: '/var/log' }), 's1')
    expect(input.kind).toBe('remote')
    if (input.kind !== 'remote') return
    expect(input.title).toBe('prod-01')
    expect(input.cwd).toBe('/var/log')
    expect(input.source.kind).toBe('remote')
    expect(input.source.root).toBe('/')
  })

  it('本地标签在根解析出来后给出本地源，根未就绪时挂载但不显示', () => {
    const pending = paneInputFor(sshTab({ kind: 'local' }), undefined)
    expect(pending).toEqual({ kind: 'hidden', reason: 'local-root-pending' })

    const input = paneInputFor(sshTab({ kind: 'local' }), 's-local', 'D:\\work\\app')
    expect(input.kind).toBe('local')
    if (input.kind !== 'local') return
    expect(input.source.kind).toBe('local')
    expect(input.source.root).toBe('D:\\work\\app')
    // 本机文件没有传输语义：上传/下载入口由 supportsTransfer 关掉。
    expect(input.source.supportsTransfer).toBe(false)
  })

  it('无活动标签时 hidden', () => {
    expect(paneInputFor(undefined, undefined)).toEqual({ kind: 'hidden', reason: 'no-session' })
  })

  it('面板可复用的会话 id 进入数据源（活动标签重连时用同主机其它标签的会话）', () => {
    const input = paneInputFor(sshTab({ sessionId: undefined }), 'fallback')
    if (input.kind !== 'remote') throw new Error('应为远端源')
    return input.source.list('/').catch(() => {})
  })
})

describe('git 标记注入', () => {
  const changes = { 'src/a.ts': 'M', 'src/new.ts': 'U', 'docs/x.md': 'D' } as const

  it('按相对根的 POSIX 键匹配，未命中的条目不挂标记', () => {
    const entries = [
      { name: 'src', path: 'D:\\repo\\src', type: 'dir' as const, isHidden: false },
      { name: 'readme.md', path: 'D:\\repo\\readme.md', type: 'file' as const, isHidden: false },
    ]
    const [src, readme] = withGitMarks(entries, changes, 'D:\\repo')
    expect(src?.git).toBeUndefined()
    expect(readme?.git).toBeUndefined()
    expect(gitMarkOf(entries[1]!, changes, 'D:\\repo')).toBeUndefined()
  })

  it('命中时返回新对象，原条目不被改写', () => {
    const entry = { name: 'a.ts', path: 'D:\\repo\\src\\a.ts', type: 'file' as const, isHidden: false }
    expect(gitMarkOf(entry, changes, 'D:\\repo')).toBe('M')
    const [marked] = withGitMarks([entry], changes, 'D:\\repo')
    expect(marked?.git).toBe('M')
    expect(entry).not.toHaveProperty('git')
  })

  it('没有变更表时原样返回（非 git 目录不显示标记也不报错）', () => {
    const entries = [{ name: 'a', path: '/a', type: 'file' as const, isHidden: false }]
    expect(withGitMarks(entries, null, '/')).toEqual(entries)
    expect(withGitMarks(entries, undefined, '/')).toEqual(entries)
  })

  it('远端根下的标记同样按相对路径对齐', () => {
    expect(gitMarkOf({ name: 'a.ts', path: '/src/a.ts', type: 'file', isHidden: false }, changes, '/')).toBe('M')
  })
})

describe('createSourceGuard：切换会话时的来源令牌', () => {
  it('同一令牌有效，换代即失效，旧令牌不能复活', () => {
    const guard = createSourceGuard()
    const first = guard.enter('remote|s1|/')
    expect(guard.isCurrent(first)).toBe(true)
    const second = guard.enter('remote|s2|/')
    expect(guard.isCurrent(second)).toBe(true)
    expect(guard.isCurrent(first)).toBe(false)
    guard.enter('remote|s1|/')
    expect(guard.isCurrent(second)).toBe(false)
  })

  it('与 UI 的“先发后到”一致：晚到的旧结果被丢弃', async () => {
    const guard = createSourceGuard()
    const first = guard.enter('a')
    const pending = delay(20).then(() => guard.isCurrent(first))
    const second = guard.enter('b')
    expect(guard.isCurrent(second)).toBe(true)
    await expect(pending).resolves.toBe(false)
  })
})

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
