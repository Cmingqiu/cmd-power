import { describe, expect, it } from 'vitest'
import type { HostSummary } from '../../src/shared/ipc'
import {
  activateTab,
  activeTab,
  addLocalTab,
  addTab,
  closeTab,
  findTabBySession,
  hostIdsOf,
  initialTabs,
  LOCAL_HOST_ID,
  LOCAL_TAB_TITLE,
  renameTab,
  setCwd,
  setInitialCwd,
  setSession,
  setShellName,
  setStatus,
  type Tab,
  type TabsState,
} from '../../src/renderer/src/tabs'

function host(id: string, name = id): HostSummary {
  return {
    id,
    name,
    host: '127.0.0.1',
    port: 22,
    username: 'tester',
    authKind: 'password',
    hasStoredSecret: false,
    source: 'manual',
  }
}

function tab(id: string, hostId = 'h1'): Tab {
  return { id, kind: 'ssh', host: host(hostId), title: hostId, group: hostId, status: 'connecting' }
}

function withTabs(...ids: string[]): { state: TabsState; ids: string[] } {
  const state = ids.reduce((accumulator, id) => addTab(accumulator, tab(id)), initialTabs())
  return { state, ids }
}

function titles(state: TabsState): string[] {
  return state.tabs.map((item) => item.id)
}

describe('标签状态 reducer', () => {
  it('新增标签追加到末尾并激活', () => {
    const first = addTab(initialTabs(), tab('t1'))
    const second = addTab(first, tab('t2'))
    expect(titles(second)).toEqual(['t1', 't2'])
    expect(second.activeId).toBe('t2')
    expect(activeTab(second)?.id).toBe('t2')
  })

  it('同名主机的新标签自动加序号，避免标签栏出现两个同名标签', () => {
    const first = addTab(initialTabs(), tab('t1'))
    const second = addTab(first, tab('t2'))
    const third = addTab(second, tab('t3'))
    expect(second.tabs.map((item) => item.title)).toEqual(['h1', 'h1 (2)'])
    expect(third.tabs.map((item) => item.title)).toEqual(['h1', 'h1 (2)', 'h1 (3)'])
  })

  it('激活已存在的标签，未知 id 不变', () => {
    const { state } = withTabs('t1', 't2')
    expect(activateTab(state, 't1').activeId).toBe('t1')
    expect(activateTab(state, 'missing')).toBe(state)
  })

  it('关闭活动标签后优先激活右侧邻居，没有右侧则取左侧', () => {
    const { state } = withTabs('t1', 't2', 't3')
    const activeMiddle = activateTab(state, 't2')
    const afterClose = closeTab(activeMiddle, 't2')
    expect(titles(afterClose)).toEqual(['t1', 't3'])
    expect(afterClose.activeId).toBe('t3')

    const activeLast = closeTab(activateTab(state, 't3'), 't3')
    expect(activeLast.activeId).toBe('t2')
  })

  it('关闭非活动标签时活动标签不变', () => {
    const { state } = withTabs('t1', 't2')
    const active = activateTab(state, 't1')
    const afterClose = closeTab(active, 't2')
    expect(titles(afterClose)).toEqual(['t1'])
    expect(afterClose.activeId).toBe('t1')
  })

  it('关闭最后一个标签后没有活动标签', () => {
    const { state } = withTabs('t1')
    const afterClose = closeTab(state, 't1')
    expect(afterClose.tabs).toEqual([])
    expect(afterClose.activeId).toBeUndefined()
    expect(activeTab(afterClose)).toBeUndefined()
  })

  it('重命名会去掉首尾空格，空标题被忽略，其余标签不受影响', () => {
    const { state } = withTabs('t1', 't2')
    const renamed = renameTab(state, 't2', '  生产机  ')
    expect(renamed.tabs.find((item) => item.id === 't2')?.title).toBe('生产机')
    expect(renameTab(state, 't2', '   ')).toBe(state)
    expect(renameTab(state, 'missing', 'x')).toBe(state)
  })

  it('写入会话 id 后标签变为已连接并清掉失败原因', () => {
    const { state } = withTabs('t1')
    const failed = setStatus(state, 't1', 'failed', 'E_UNREACHABLE 连不上')
    expect(failed.tabs[0]?.status).toBe('failed')
    expect(failed.tabs[0]?.detail).toContain('E_UNREACHABLE')

    const connected = setSession(failed, 't1', 'session-1')
    expect(connected.tabs[0]?.sessionId).toBe('session-1')
    expect(connected.tabs[0]?.status).toBe('connected')
    expect(connected.tabs[0]?.detail).toBeUndefined()
  })

  it('断开后保留旧会话输出所需信息：session 可被清掉但标签仍在', () => {
    const { state } = withTabs('t1')
    const connected = setSession(state, 't1', 'session-1')
    const closed = setStatus(connected, 't1', 'closed')
    const cleared = setSession(closed, 't1', undefined)
    expect(cleared.tabs[0]?.sessionId).toBeUndefined()
    expect(cleared.tabs[0]?.status).toBe('closed')
  })

  it('按会话 id 反查标签', () => {
    let state = withTabs('t1', 't2').state
    state = setSession(state, 't2', 'session-b')
    expect(findTabBySession(state, 'session-b')?.id).toBe('t2')
    expect(findTabBySession(state, 'session-a')).toBeUndefined()
  })

  it('记录每标签的 cwd，其他标签不受影响', () => {
    const { state } = withTabs('t1', 't2')
    const updated = setCwd(state, 't1', '/var/log')
    expect(updated.tabs[0]?.cwd).toBe('/var/log')
    expect(updated.tabs[1]?.cwd).toBeUndefined()
  })

  it('初始目录只写目标标签；重新连接不清掉它', () => {
    const state = addLocalTab(withTabs('t1', 't2').state, 'l1')
    const updated = setInitialCwd(state, 'l1', 'C:\\Users\\tester')
    expect(updated.tabs.find((item) => item.id === 'l1')?.initialCwd).toBe('C:\\Users\\tester')
    expect(updated.tabs.find((item) => item.id === 't1')?.initialCwd).toBeUndefined()
    expect(setInitialCwd(updated, 'l1', 'C:\\Users\\tester')).toBe(updated)

    const reconnected = setStatus(setSession(updated, 'l1', undefined), 'l1', 'connecting')
    expect(reconnected.tabs.find((item) => item.id === 'l1')?.initialCwd).toBe('C:\\Users\\tester')
  })

  it('只返回去重后的主机 id，保持标签出现顺序', () => {
    const state = withTabs('t1', 't2', 't3').state
    const mixed = addTab(state, tab('t4', 'h2'))
    expect(hostIdsOf(mixed)).toEqual(['h1', 'h2'])
  })

  it('新增本地标签使用伪主机与「本地终端」标题，并激活它', () => {
    const state = addLocalTab(initialTabs(), 'local-1')
    const tab = state.tabs[0]
    expect(tab).toMatchObject({ id: 'local-1', kind: 'local', title: LOCAL_TAB_TITLE, status: 'connecting' })
    expect(tab?.host.id).toBe(LOCAL_HOST_ID)
    expect(state.activeId).toBe('local-1')
  })

  it('多个本地标签靠标题序号区分，与 SSH 标签共用编号规则', () => {
    const first = addLocalTab(initialTabs(), 'l1')
    const second = addLocalTab(first, 'l2')
    expect(second.tabs.map((item) => item.title)).toEqual([LOCAL_TAB_TITLE, `${LOCAL_TAB_TITLE} (2)`])
  })

  it('主机面板只统计 SSH 标签：本地标签不产生主机 id', () => {
    let state = addTab(initialTabs(), tab('t1'))
    state = addLocalTab(state, 'l1')
    expect(hostIdsOf(state)).toEqual(['h1'])
    expect(hostIdsOf(addLocalTab(initialTabs(), 'l2'))).toEqual([])
  })

  it('写入实际 shell 名只影响目标标签，且断开重连保留这个名字', () => {
    const { state } = withTabs('t1', 't2')
    const local = addLocalTab(state, 'l1')
    const named = setShellName(local, 'l1', 'pwsh')
    expect(named.tabs.find((item) => item.id === 'l1')?.shellName).toBe('pwsh')
    expect(named.tabs.find((item) => item.id === 't1')?.shellName).toBeUndefined()

    const reconnected = setSession(named, 'l1', 'session-2')
    expect(reconnected.tabs.find((item) => item.id === 'l1')?.shellName).toBe('pwsh')
  })
})
