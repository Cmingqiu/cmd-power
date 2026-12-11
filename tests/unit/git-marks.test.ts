import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitStatusDto, GitStatusInput } from '../../src/shared/ipc'
import { gitMarkOf, withGitMarks } from '../../src/renderer/src/files/pane-input'
import type { TreeEntry } from '../../src/renderer/src/files/source'
import {
  GIT_STATUS_DEBOUNCE_MS,
  createGitStatusQuery,
  gitStatusKeyOf,
  type GitStatusTarget,
} from '../../src/renderer/src/files/use-git-status'

function fileEntry(path: string): TreeEntry {
  return { name: path.split(/[/\\]/).pop() ?? path, path, type: 'file', isHidden: false }
}

/** 目标取自 hook 同款键函数：单测和真实接线共用一套换代口径。 */
function targetOf(input: GitStatusInput): GitStatusTarget {
  return {
    key: gitStatusKeyOf({ source: input.source, root: input.path, sessionId: input.sessionId, enabled: true }),
    input,
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void } {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

const LOCAL_A: GitStatusInput = { source: 'local', path: 'D:\\work\\app' }
const LOCAL_B: GitStatusInput = { source: 'local', path: 'D:\\work\\other' }
const REMOTE_A: GitStatusInput = { source: 'remote', path: '/srv/app', sessionId: 'session-a' }
const REMOTE_B: GitStatusInput = { source: 'remote', path: '/srv/app', sessionId: 'session-b' }

describe('git 标记的根相对路径换算', () => {
  it('远端根 /：git 键是相对仓库根的路径，根在仓库之上时按 / 换算', () => {
    expect(gitMarkOf(fileEntry('/home/dev/app/src/a.ts'), { 'home/dev/app/src/a.ts': 'M' }, '/')).toBe('M')
  })

  it('面板根就是仓库根时，git 键原样命中', () => {
    expect(gitMarkOf(fileEntry('/home/dev/app/src/a.ts'), { 'src/a.ts': 'U' }, '/home/dev/app')).toBe('U')
  })

  it('本地 Windows 根：反斜杠条目换算成正斜杠键', () => {
    expect(gitMarkOf(fileEntry('D:\\work\\app\\src\\a.ts'), { 'src/a.ts': 'A' }, 'D:\\work\\app')).toBe('A')
  })

  it('根的大小写与条目不一致时仍能换算（Windows 盘符与用户输入都可能大小写不同）', () => {
    expect(gitMarkOf(fileEntry('D:\\work\\app\\src\\a.ts'), { 'src/a.ts': 'M' }, 'd:\\WORK\\app')).toBe('M')
  })

  it('根之外的路径不参与标记', () => {
    expect(gitMarkOf(fileEntry('D:\\other\\a.ts'), { 'a.ts': 'M' }, 'D:\\work\\app')).toBeUndefined()
  })

  it('withGitMarks 只给命中的条目挂标记，且不修改入参', () => {
    const entries = [fileEntry('D:\\work\\app\\src\\a.ts'), fileEntry('D:\\work\\app\\src\\b.ts')]
    const marked = withGitMarks(entries, { 'src/a.ts': 'D' }, 'D:\\work\\app')
    expect(marked[0]?.git).toBe('D')
    expect(marked[1]?.git).toBeUndefined()
    expect(entries[0]?.git).toBeUndefined()
    expect(marked).not.toBe(entries)
  })

  it('变更表缺失时原样复制，调用方不必分支', () => {
    const entries = [fileEntry('D:\\work\\app\\src\\a.ts')]
    expect(withGitMarks(entries, null, 'D:\\work\\app')).toEqual(entries)
    expect(withGitMarks(entries, undefined, 'D:\\work\\app')).toEqual(entries)
  })
})

describe('git 查询键：来源 + 会话 + 路径', () => {
  it('未启用、无路径、远端缺会话都不产生查询目标', () => {
    expect(gitStatusKeyOf({ source: 'local', root: 'C:\\work', enabled: false })).toBe('')
    expect(gitStatusKeyOf({ source: 'local', root: undefined, enabled: true })).toBe('')
    expect(gitStatusKeyOf({ source: 'local', root: '   ', enabled: true })).toBe('')
    expect(gitStatusKeyOf({ source: 'remote', root: '/srv/app', enabled: true })).toBe('')
  })

  it('来源、会话、路径任一变化都换键（换会话即换代）', () => {
    const keys = [
      gitStatusKeyOf({ source: 'local', root: 'D:\\work\\app', enabled: true }),
      gitStatusKeyOf({ source: 'local', root: 'D:\\work\\other', enabled: true }),
      gitStatusKeyOf({ source: 'remote', root: '/srv/app', sessionId: 'session-a', enabled: true }),
      gitStatusKeyOf({ source: 'remote', root: '/srv/app', sessionId: 'session-b', enabled: true }),
    ]
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('本地查询不受会话 id 影响：重连换了 sessionId 但路径没变，不必重查', () => {
    expect(gitStatusKeyOf({ source: 'local', root: 'D:\\work\\app', sessionId: 'a', enabled: true })).toBe(
      gitStatusKeyOf({ source: 'local', root: 'D:\\work\\app', sessionId: 'b', enabled: true }),
    )
  })
})

describe('git 状态查询：防抖与过期丢弃（Review Focus 1）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('500ms 防抖：不足防抖时间不发请求', async () => {
    const fetch = vi.fn<(input: GitStatusInput) => Promise<GitStatusDto>>().mockResolvedValue({
      branch: 'main',
      changes: null,
    })
    const query = createGitStatusQuery({ fetch })

    query.select(targetOf(LOCAL_A))
    await vi.advanceTimersByTimeAsync(GIT_STATUS_DEBOUNCE_MS - 1)
    expect(fetch).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith(LOCAL_A)
  })

  it('连续切目录只查最后一个：排期被替换而不是堆积', async () => {
    const fetch = vi.fn<(input: GitStatusInput) => Promise<GitStatusDto>>().mockResolvedValue({
      branch: 'main',
      changes: null,
    })
    const query = createGitStatusQuery({ fetch })

    query.select(targetOf(LOCAL_A))
    await vi.advanceTimersByTimeAsync(300)
    query.select(targetOf(LOCAL_B))
    await vi.advanceTimersByTimeAsync(GIT_STATUS_DEBOUNCE_MS - 1)
    expect(fetch).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith(LOCAL_B)
  })

  it('切会话时上一会话的晚到结果被丢弃，不覆盖当前会话', async () => {
    const fromA = deferred<GitStatusDto>()
    const fromB = deferred<GitStatusDto>()
    const fetch = vi
      .fn<(input: GitStatusInput) => Promise<GitStatusDto>>()
      .mockReturnValueOnce(fromA.promise)
      .mockReturnValueOnce(fromB.promise)
    const query = createGitStatusQuery({ fetch })

    query.select(targetOf(REMOTE_A))
    await vi.advanceTimersByTimeAsync(GIT_STATUS_DEBOUNCE_MS)
    expect(fetch).toHaveBeenCalledWith(REMOTE_A)

    // 会话 A 的请求仍在途时切到会话 B：A 的结果回来必须被丢掉。
    query.select(targetOf(REMOTE_B))
    await vi.advanceTimersByTimeAsync(0)
    expect(query.getSnapshot()).toEqual({ key: '', branch: null, changes: null })

    fromA.resolve({ branch: 'main', changes: { 'stale.ts': 'M' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(query.getSnapshot().branch).toBeNull()
    expect(query.getSnapshot().changes).toBeNull()

    await vi.advanceTimersByTimeAsync(GIT_STATUS_DEBOUNCE_MS)
    expect(fetch).toHaveBeenLastCalledWith(REMOTE_B)
    fromB.resolve({ branch: 'release', changes: { 'fresh.ts': 'U' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(query.getSnapshot()).toEqual({
      key: targetOf(REMOTE_B).key,
      branch: 'release',
      changes: { 'fresh.ts': 'U' },
    })
  })

  it('同一目标的新请求会顶掉在途的旧请求，避免旧结果压住新结果', async () => {
    const first = deferred<GitStatusDto>()
    const second = deferred<GitStatusDto>()
    const fetch = vi
      .fn<(input: GitStatusInput) => Promise<GitStatusDto>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const query = createGitStatusQuery({ fetch })

    query.select(targetOf(LOCAL_A))
    await vi.advanceTimersByTimeAsync(GIT_STATUS_DEBOUNCE_MS)
    query.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetch).toHaveBeenCalledTimes(2)

    first.resolve({ branch: 'old', changes: { 'a.ts': 'M' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(query.getSnapshot().branch).toBeNull()

    second.resolve({ branch: 'main', changes: { 'a.ts': 'M' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(query.getSnapshot().branch).toBe('main')
  })

  it('刷新跳过防抖立即重查当前目标', async () => {
    const fetch = vi.fn<(input: GitStatusInput) => Promise<GitStatusDto>>().mockResolvedValue({
      branch: 'main',
      changes: null,
    })
    const query = createGitStatusQuery({ fetch })

    query.select(targetOf(LOCAL_A))
    await vi.advanceTimersByTimeAsync(GIT_STATUS_DEBOUNCE_MS)
    expect(fetch).toHaveBeenCalledTimes(1)

    query.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('查询失败静默：保持空结果，不向上抛也不留错误态', async () => {
    const fetch = vi.fn<(input: GitStatusInput) => Promise<GitStatusDto>>().mockRejectedValue(new Error('git 不可用'))
    const query = createGitStatusQuery({ fetch })

    query.select(targetOf(LOCAL_A))
    await vi.advanceTimersByTimeAsync(GIT_STATUS_DEBOUNCE_MS)
    expect(query.getSnapshot()).toEqual({ key: '', branch: null, changes: null })
  })

  it('目标消失时清空结果并停掉排期（非仓库/未启用都走这条）', async () => {
    const fetch = vi.fn<(input: GitStatusInput) => Promise<GitStatusDto>>().mockResolvedValue({
      branch: 'main',
      changes: { 'a.ts': 'M' },
    })
    const query = createGitStatusQuery({ fetch })

    query.select(targetOf(LOCAL_A))
    await vi.advanceTimersByTimeAsync(GIT_STATUS_DEBOUNCE_MS)
    await vi.advanceTimersByTimeAsync(0)
    expect(query.getSnapshot().branch).toBe('main')

    query.select(undefined)
    expect(query.getSnapshot()).toEqual({ key: '', branch: null, changes: null })

    // 刷新在没有目标时是空操作：不能拿上一次的路径继续查。
    query.refresh()
    await vi.advanceTimersByTimeAsync(GIT_STATUS_DEBOUNCE_MS)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('订阅者在结果落地时收到通知', async () => {
    const fetch = vi.fn<(input: GitStatusInput) => Promise<GitStatusDto>>().mockResolvedValue({
      branch: 'main',
      changes: null,
    })
    const query = createGitStatusQuery({ fetch })
    const listener = vi.fn()
    const unsubscribe = query.subscribe(listener)

    query.select(targetOf(LOCAL_A))
    await vi.advanceTimersByTimeAsync(GIT_STATUS_DEBOUNCE_MS)
    await vi.advanceTimersByTimeAsync(0)
    expect(listener).toHaveBeenCalled()
    expect(query.getSnapshot().branch).toBe('main')

    unsubscribe()
    listener.mockClear()
    query.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(listener).not.toHaveBeenCalled()
  })
})


