import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { HostSummary, SessionSnapshot } from '../../src/shared/ipc'
import { normalizeSessionSnapshot, SessionStateStore } from '../../src/main/store/session-state'

async function tempDir(): Promise<string> {
  return await mkdtemp(join(tmpdir(), 'cmdpower-session-state-'))
}

function host(id: string, overrides: Partial<HostSummary> = {}): HostSummary {
  return {
    id,
    name: id,
    host: '127.0.0.1',
    port: 22,
    username: 'tester',
    authKind: 'password',
    hasStoredSecret: true,
    source: 'manual',
    ...overrides,
  }
}

function snapshot(): SessionSnapshot {
  return {
    tabs: [
      { id: 't1', kind: 'ssh', host: host('h1'), title: '生产机', group: '生产' },
      { id: 't2', kind: 'local', title: '本地终端', group: 'Local' },
    ],
    activeId: 't2',
  }
}

describe('normalizeSessionSnapshot', () => {
  it('合法快照原样保留，本地标签不携带主机', () => {
    const valid = snapshot()
    expect(normalizeSessionSnapshot(valid)).toEqual(valid)

    const withLocalHost = {
      tabs: [{ id: 'l1', kind: 'local', title: '本地终端', group: 'Local', host: host('h1') }],
      activeId: 'l1',
    }
    expect(normalizeSessionSnapshot(withLocalHost)).toEqual({
      tabs: [{ id: 'l1', kind: 'local', title: '本地终端', group: 'Local' }],
      activeId: 'l1',
    })
  })

  it('空清单是合法快照，无效 activeId 归为 null', () => {
    expect(normalizeSessionSnapshot({ tabs: [], activeId: 'ghost' })).toEqual({ tabs: [], activeId: null })
    expect(normalizeSessionSnapshot({ tabs: snapshot().tabs, activeId: 'ghost' })).toEqual({
      tabs: snapshot().tabs,
      activeId: null,
    })
    expect(normalizeSessionSnapshot({ tabs: snapshot().tabs, activeId: null })?.activeId).toBeNull()
  })

  it('坏条目逐条丢弃：非对象、空 id、未知 kind、空标题、重复 id、缺主机或主机字段非法的 SSH', () => {
    const raw = {
      tabs: [
        null,
        'nope',
        { id: '', kind: 'local', title: '本地终端', group: 'Local' },
        { id: 'x1', kind: 'telnet', title: 'x', group: 'SSH' },
        { id: 'x2', kind: 'local', title: '   ', group: 'Local' },
        { id: 't1', kind: 'ssh', title: '没有主机', group: 'SSH' },
        { id: 't2', kind: 'ssh', host: { ...host('h1'), port: 0 }, title: '端口非法', group: 'SSH' },
        { id: 't3', kind: 'ssh', host: { ...host('h1'), authKind: 'magic' }, title: '认证非法', group: 'SSH' },
        { id: 'ok', kind: 'ssh', host: host('h2'), title: '生产机', group: '生产' },
        { id: 'ok', kind: 'local', title: '重复', group: 'Local' },
      ],
      activeId: 'ok',
    }
    expect(normalizeSessionSnapshot(raw)).toEqual({
      tabs: [{ id: 'ok', kind: 'ssh', host: host('h2'), title: '生产机', group: '生产' }],
      activeId: 'ok',
    })
  })

  it('整体结构不可用返回 null', () => {
    expect(normalizeSessionSnapshot(null)).toBeNull()
    expect(normalizeSessionSnapshot('x')).toBeNull()
    expect(normalizeSessionSnapshot([])).toBeNull()
    expect(normalizeSessionSnapshot({})).toBeNull()
    expect(normalizeSessionSnapshot({ tabs: 'nope', activeId: null })).toBeNull()
    expect(normalizeSessionSnapshot({ snapshot: snapshot() })).toBeNull()
  })
})

describe('SessionStateStore', () => {
  it('没有快照时读到 null；保存后重建实例仍能读回', async () => {
    const directory = await tempDir()
    try {
      const store = new SessionStateStore(directory)
      expect(await store.read()).toBeNull()

      await store.save(snapshot())
      const reopened = new SessionStateStore(directory)
      expect(await reopened.read()).toEqual(snapshot())

      const raw = JSON.parse(await readFile(join(directory, 'sessions.json'), 'utf8')) as Record<string, unknown>
      expect(raw.schemaVersion).toBe(1)
      expect(raw.snapshot).toEqual(snapshot())
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('空清单保存后是可区分的合法状态，不会读回 null', async () => {
    const directory = await tempDir()
    try {
      const store = new SessionStateStore(directory)
      await store.save({ tabs: [], activeId: null })
      expect(await new SessionStateStore(directory).read()).toEqual({ tabs: [], activeId: null })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('连续保存按调用顺序串行落盘，最后一个是最终值', async () => {
    const directory = await tempDir()
    try {
      const store = new SessionStateStore(directory)
      const first = snapshot()
      const second: SessionSnapshot = {
        tabs: [{ id: 't9', kind: 'local', title: '第二次', group: 'Local' }],
        activeId: 't9',
      }
      const order: string[] = []
      const p1 = store.save(first).then(() => order.push('first'))
      const p2 = store.save(second).then(() => order.push('second'))
      await store.flush()
      await Promise.all([p1, p2])
      expect(order).toEqual(['first', 'second'])
      expect(await new SessionStateStore(directory).read()).toEqual(second)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('flush 等到队列里最后一笔写完', async () => {
    const directory = await tempDir()
    try {
      const store = new SessionStateStore(directory)
      void store.save(snapshot())
      await store.flush()
      expect(await new SessionStateStore(directory).read()).toEqual(snapshot())
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('flush 期间追加的写入也要等完', async () => {
    const directory = await tempDir()
    try {
      const store = new SessionStateStore(directory)
      const first = store.save(snapshot())
      const flushing = store.flush()
      const second: SessionSnapshot = {
        tabs: [{ id: 't2', kind: 'local', title: '第二笔', group: 'Local' }],
        activeId: 't2',
      }
      const secondSave = store.save(second)
      await flushing
      expect(await new SessionStateStore(directory).read()).toEqual(second)
      await Promise.all([first, secondSave])
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('某一笔写入失败不打断队列：下一笔保存仍成功', async () => {
    const directory = await tempDir()
    try {
      const store = new SessionStateStore(directory)
      await store.save(snapshot())
      // 用目录占住目标文件，让这一笔的 rename 失败。
      await rm(join(directory, 'sessions.json'))
      await mkdir(join(directory, 'sessions.json'))
      const next: SessionSnapshot = { tabs: [], activeId: null }
      await expect(store.save(next)).rejects.toThrow()
      await rm(join(directory, 'sessions.json'), { recursive: true, force: true })
      await store.save(next)
      expect(await new SessionStateStore(directory).read()).toEqual(next)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('缺版本号或未来版本当作没有快照；当前版本且结构不可用也回到 null', async () => {
    const directory = await tempDir()
    try {
      await writeFile(join(directory, 'sessions.json'), '{broken', 'utf8')
      expect(await new SessionStateStore(directory).read()).toBeNull()
      expect(await readFile(join(directory, 'sessions.json.corrupt'), 'utf8')).toBe('{broken')

      await writeFile(join(directory, 'sessions.json'), JSON.stringify({ schemaVersion: 1, snapshot: { tabs: 7 } }), 'utf8')
      expect(await new SessionStateStore(directory).read()).toBeNull()

      await writeFile(join(directory, 'sessions.json'), JSON.stringify({ schemaVersion: 2, snapshot: snapshot() }), 'utf8')
      expect(await new SessionStateStore(directory).read()).toBeNull()

      await writeFile(join(directory, 'sessions.json'), JSON.stringify({ snapshot: snapshot() }), 'utf8')
      expect(await new SessionStateStore(directory).read()).toBeNull()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
