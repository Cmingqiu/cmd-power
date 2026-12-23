import { describe, expect, it } from 'vitest'
import type { HostSummary, SessionSnapshot } from '../../src/shared/ipc'
import {
  activateTab,
  addLocalTab,
  addTab,
  canAutoConnect,
  initialTabs,
  LOCAL_HOST,
  MISSING_HOST_DETAIL,
  renameTab,
  restoreTabs,
  setCwd,
  setGroup,
  setShellName,
  setStatus,
  snapshotOf,
  type Tab,
} from '../../src/renderer/src/tabs'

function host(id: string, overrides: Partial<HostSummary> = {}): HostSummary {
  return {
    id,
    name: id,
    host: '127.0.0.1',
    port: 22,
    username: 'tester',
    authKind: 'password',
    hasStoredSecret: false,
    source: 'manual',
    ...overrides,
  }
}

function sshTab(id: string, hostSummary: HostSummary, overrides: Partial<Tab> = {}): Tab {
  return {
    id,
    kind: 'ssh',
    host: hostSummary,
    title: hostSummary.name,
    group: 'SSH',
    status: 'connecting',
    ...overrides,
  }
}

describe('会话快照 snapshotOf', () => {
  it('只保留重建标签所需的字段：状态、cwd、shell 名、自动连接标记都不进快照', () => {
    const h1 = host('h1')
    let state = addTab(initialTabs(), sshTab('t1', h1, { status: 'connected' }))
    state = setCwd(state, 't1', '/var/log')
    state = setShellName(state, 't1', 'pwsh')
    state = setGroup(state, 't1', '生产')
    state = { ...state, tabs: state.tabs.map((tab) => ({ ...tab, autoConnect: true, missingHost: true })) }
    state = renameTab(state, 't1', '生产机')

    const snapshot = snapshotOf(state)
    expect(snapshot).toEqual({
      tabs: [{ id: 't1', kind: 'ssh', host: h1, title: '生产机', group: '生产' }],
      activeId: 't1',
    })
    expect(Object.keys(snapshot.tabs[0] ?? {}).sort()).toEqual(['group', 'host', 'id', 'kind', 'title'])

    expect(snapshotOf(setStatus(state, 't1', 'closed'))).toEqual(snapshot)
    expect(snapshotOf(setCwd(state, 't1', '/tmp'))).toEqual(snapshot)
    expect(snapshotOf(setShellName(state, 't1', 'cmd'))).toEqual(snapshot)
  })

  it('本地标签不带主机；改名、换组、切页会改变快照', () => {
    const local = addLocalTab(initialTabs(), 'l1', 'Local')
    const snapshot = snapshotOf(local)
    expect(snapshot.tabs[0]).toEqual({ id: 'l1', kind: 'local', title: '本地终端', group: 'Local' })
    expect('host' in (snapshot.tabs[0] ?? {})).toBe(false)
    expect(snapshot.activeId).toBe('l1')

    const withSecond = addTab(local, sshTab('t2', host('h2')))
    expect(snapshotOf(withSecond).activeId).toBe('t2')
    expect(snapshotOf(activateTab(withSecond, 'l1')).activeId).toBe('l1')
    expect(snapshotOf(renameTab(withSecond, 'l1', '本机')).tabs[0]?.title).toBe('本机')
    expect(snapshotOf(setGroup(withSecond, 'l1', '常用')).tabs[0]?.group).toBe('常用')
  })
})

describe('可免交互自动连接 canAutoConnect', () => {
  it('手动主机看是否保存了凭据', () => {
    expect(canAutoConnect(host('h1', { hasStoredSecret: true }))).toBe(true)
    expect(canAutoConnect(host('h1', { hasStoredSecret: false }))).toBe(false)
  })

  it('ssh-config 私钥主机 hasStoredSecret 恒为 false，但 IdentityFile 可直接用', () => {
    expect(
      canAutoConnect(host('ssh-config:box', { source: 'ssh-config', authKind: 'privateKey', hasStoredSecret: false })),
    ).toBe(true)
    expect(canAutoConnect(host('ssh-config:box', { source: 'ssh-config', authKind: 'password' }))).toBe(false)
  })
})

describe('启动恢复 restoreTabs', () => {
  const h1 = host('h1', { name: '主机1', hasStoredSecret: true })
  const h2 = host('h2', { name: '主机2', hasStoredSecret: true })

  it('保持顺序、标题、分组与当前页；本地开新 shell，非当前 SSH 不连接', () => {
    const snapshot: SessionSnapshot = {
      tabs: [
        { id: 't1', kind: 'ssh', host: h1, title: '生产机', group: '生产' },
        { id: 't2', kind: 'ssh', host: h2, title: '测试机', group: '测试' },
        { id: 't3', kind: 'local', title: '本地终端', group: 'Local' },
      ],
      activeId: 't2',
    }
    const restored = restoreTabs(snapshot, [h1, h2])

    expect(restored.tabs.map((tab) => tab.id)).toEqual(['t1', 't2', 't3'])
    expect(restored.tabs.map((tab) => [tab.title, tab.group])).toEqual([
      ['生产机', '生产'],
      ['测试机', '测试'],
      ['本地终端', 'Local'],
    ])
    expect(restored.activeId).toBe('t2')
    expect(restored.tabs[0]).toMatchObject({ status: 'closed' })
    expect(restored.tabs[0]?.autoConnect).toBeFalsy()
    expect(restored.tabs[1]).toMatchObject({ status: 'connecting', autoConnect: true })
    expect(restored.tabs[1]?.host).toEqual(h2)
    expect(restored.tabs[2]).toMatchObject({ kind: 'local', host: LOCAL_HOST, status: 'connecting' })
    // 恢复结果再取快照应与原快照一致：瞬态字段不会污染存档。
    expect(snapshotOf(restored)).toEqual(snapshot)
  })

  it('当前页是本地时不自动连任何 SSH 标签', () => {
    const snapshot: SessionSnapshot = {
      tabs: [
        { id: 't1', kind: 'ssh', host: h1, title: '生产机', group: 'SSH' },
        { id: 't2', kind: 'local', title: '本地终端', group: 'Local' },
      ],
      activeId: 't2',
    }
    const restored = restoreTabs(snapshot, [h1])
    expect(restored.tabs[0]).toMatchObject({ status: 'closed' })
    expect(restored.tabs[0]?.autoConnect).toBeFalsy()
    expect(restored.tabs[1]?.status).toBe('connecting')
  })

  it('当前页没有免交互凭据时停在已断开，不自动连', () => {
    const noSecret = host('h1', { hasStoredSecret: false })
    const restored = restoreTabs(
      {
        tabs: [{ id: 't1', kind: 'ssh', host: noSecret, title: '生产机', group: 'SSH' }],
        activeId: 't1',
      },
      [noSecret],
    )
    expect(restored.tabs[0]).toMatchObject({ status: 'closed' })
    expect(restored.tabs[0]?.autoConnect).toBeFalsy()
  })

  it('ssh-config 私钥主机的当前页即使 hasStoredSecret 为 false 也自动连', () => {
    const imported = host('ssh-config:box', {
      source: 'ssh-config',
      authKind: 'privateKey',
      hasStoredSecret: false,
    })
    const restored = restoreTabs(
      { tabs: [{ id: 't1', kind: 'ssh', host: imported, title: 'box', group: 'SSH' }], activeId: 't1' },
      [imported],
    )
    expect(restored.tabs[0]).toMatchObject({ status: 'connecting', autoConnect: true })
  })

  it('主机已不在清单：保留标签与主机快照，写明原因、不自动连', () => {
    const gone = host('gone', { name: '旧机器' })
    const snapshot: SessionSnapshot = {
      tabs: [{ id: 't1', kind: 'ssh', host: gone, title: '旧机器', group: 'SSH' }],
      activeId: 't1',
    }
    const restored = restoreTabs(snapshot, [h1])
    expect(restored.tabs).toHaveLength(1)
    expect(restored.tabs[0]).toMatchObject({
      kind: 'ssh',
      host: gone,
      title: '旧机器',
      status: 'failed',
      detail: MISSING_HOST_DETAIL,
      missingHost: true,
    })
    expect(restored.tabs[0]?.autoConnect).toBeFalsy()
    expect(snapshotOf(restored)).toEqual(snapshot)
  })

  it('恢复时用最新的主机清单：主机凭据状态变化以新值为准', () => {
    const stale = host('h1', { hasStoredSecret: true })
    const fresh = host('h1', { hasStoredSecret: false })
    const restored = restoreTabs(
      { tabs: [{ id: 't1', kind: 'ssh', host: stale, title: '生产机', group: 'SSH' }], activeId: 't1' },
      [fresh],
    )
    expect(restored.tabs[0]?.host).toEqual(fresh)
    expect(restored.tabs[0]?.status).toBe('closed')
  })

  it('activeId 无效时取第一个标签，缺主机字段的 SSH 条目被跳过', () => {
    const restored = restoreTabs(
      {
        tabs: [
          { id: 'bad', kind: 'ssh', title: '没有主机', group: 'SSH' },
          { id: 't1', kind: 'local', title: '本地终端', group: 'Local' },
        ],
        activeId: 'missing',
      },
      [],
    )
    expect(restored.tabs.map((tab) => tab.id)).toEqual(['t1'])
    expect(restored.activeId).toBe('t1')
  })

  it('空快照是合法的空工作区，不是首次启动', () => {
    expect(restoreTabs({ tabs: [], activeId: null }, [])).toEqual({ tabs: [], activeId: undefined })
  })
})
