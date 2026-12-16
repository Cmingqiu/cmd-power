import { describe, expect, it } from 'vitest'
import { addLocalTab, addTab, defaultGroup, groupsOf, initialTabs, setGroup, type Tab } from '../../src/renderer/src/tabs'

const tab = (id: string, group: string): Tab => ({
  id, kind: 'local', host: { id: 'local', name: '本地终端', host: 'localhost', port: 0, username: '', authKind: 'password', hasStoredSecret: false, source: 'manual' },
  title: id, status: 'connected', group,
})

describe('groupsOf', () => {
  it('按首次出现顺序聚合且计数正确', () => {
    const state = { tabs: [tab('a', 'Frontend'), tab('b', 'Backend'), tab('c', 'Frontend')], activeId: 'a' }
    expect(groupsOf(state).map((g) => [g.name, g.count])).toEqual([['Frontend', 2], ['Backend', 1]])
  })
  it('空状态返回空数组', () => {
    expect(groupsOf(initialTabs())).toEqual([])
  })
})

describe('defaultGroup', () => {
  it('本地终端归 Local、SSH 会话归 SSH', () => {
    expect(defaultGroup('local')).toBe('Local')
    expect(defaultGroup('ssh')).toBe('SSH')
  })
  it('不再沿用最近分组或主机名', () => {
    const legacyCall = defaultGroup as (kind: 'local' | 'ssh', hostName: string, recentGroups: readonly string[]) => string
    expect(legacyCall('local', '本地终端', ['Backend', 'Frontend'])).toBe('Local')
    expect(legacyCall('ssh', 'prod-01', ['Backend'])).toBe('SSH')
  })
})

describe('setGroup', () => {
  it('只改目标会话的分组', () => {
    const state = addTab(initialTabs(), tab('a', 'Frontend'))
    expect(setGroup(state, 'a', 'Backend').tabs[0]?.group).toBe('Backend')
  })
})

describe('addTab 默认分组', () => {
  it('省略 group 的 SSH 标签归到 SSH 分组', () => {
    const state = addTab(initialTabs(), {
      id: 'prod',
      kind: 'ssh',
      host: { id: 'prod-01', name: 'prod-01', host: '10.0.0.1', port: 22, username: 'ops', authKind: 'password', hasStoredSecret: false, source: 'manual' },
      title: 'prod-01',
      status: 'connecting',
    })
    expect(state.tabs[0]?.group).toBe('SSH')
  })

  it('本地标签归到 Local 分组', () => {
    const state = addLocalTab(initialTabs(), 'local-1')
    expect(state.tabs[0]?.group).toBe('Local')
    expect(groupsOf(state).map((group) => group.name)).toEqual(['Local'])
  })

  it('调用方显式给出的分组原样保留', () => {
    const state = addTab(initialTabs(), tab('a', 'Frontend'))
    expect(state.tabs[0]?.group).toBe('Frontend')
  })
})
