import { describe, expect, it } from 'vitest'
import { addTab, defaultGroup, groupsOf, initialTabs, rememberGroup, setGroup, type Tab } from '../../src/renderer/src/tabs'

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
  it('优先最近分组', () => {
    expect(defaultGroup('local', '本地终端', ['Backend', 'Frontend'])).toBe('Backend')
  })
  it('没有最近分组时本地归 Local、SSH 归主机名', () => {
    expect(defaultGroup('local', '本地终端', [])).toBe('Local')
    expect(defaultGroup('ssh', 'prod-01', [])).toBe('prod-01')
  })
})

describe('rememberGroup', () => {
  it('去重、最新在前、上限 8', () => {
    const list = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    expect(rememberGroup(list, 'd')).toEqual(['d', 'a', 'b', 'c', 'e', 'f', 'g', 'h'])
    expect(rememberGroup(list, 'z')).toHaveLength(8)
    expect(rememberGroup(list, 'z')[0]).toBe('z')
  })
})

describe('setGroup', () => {
  it('只改目标会话的分组', () => {
    const state = addTab(initialTabs(), tab('a', 'Frontend'))
    expect(setGroup(state, 'a', 'Backend').tabs[0]?.group).toBe('Backend')
  })
})
