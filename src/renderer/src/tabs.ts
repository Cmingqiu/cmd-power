import type { HostSummary } from '../../shared/ipc'

export type TabStatus = 'connecting' | 'connected' | 'closed' | 'failed'

export type Tab = {
  id: string
  host: HostSummary
  /** 标签栏显示名，默认取主机名，可重命名。 */
  title: string
  status: TabStatus
  /** 失败原因或连接中的补充说明。 */
  detail?: string
  /** 会话建立后由主进程分配；断开重连前会被清掉，标签本身保留。 */
  sessionId?: string
  /** 远端 shell 通过 OSC 7 上报的当前目录，仅用于活动标签的面板跟随。 */
  cwd?: string
}

export type TabsState = {
  tabs: readonly Tab[]
  activeId?: string
}

export function initialTabs(): TabsState {
  return { tabs: [], activeId: undefined }
}

export function addTab(state: TabsState, tab: Tab): TabsState {
  // 同一主机可以开多个标签，标题带上序号，关闭/重命名时才不会认错。
  return { tabs: [...state.tabs, { ...tab, title: uniqueTitle(state.tabs, tab.title) }], activeId: tab.id }
}

function uniqueTitle(tabs: readonly Tab[], title: string): string {
  const used = new Set(tabs.map((tab) => tab.title))
  if (!used.has(title)) return title
  for (let index = 2; ; index += 1) {
    const candidate = `${title} (${index})`
    if (!used.has(candidate)) return candidate
  }
}

export function activeTab(state: TabsState): Tab | undefined {
  return state.tabs.find((tab) => tab.id === state.activeId)
}

export function activateTab(state: TabsState, id: string): TabsState {
  if (!state.tabs.some((tab) => tab.id === id) || state.activeId === id) return state
  return { ...state, activeId: id }
}

/** 关闭活动标签后优先激活右侧邻居（视觉上等价于「下一个」），没有右侧才取左侧。 */
export function closeTab(state: TabsState, id: string): TabsState {
  const index = state.tabs.findIndex((tab) => tab.id === id)
  if (index < 0) return state
  const tabs = state.tabs.filter((tab) => tab.id !== id)
  if (state.activeId !== id) return { tabs, activeId: state.activeId }
  const neighbour = tabs[index] ?? tabs[index - 1]
  return { tabs, activeId: neighbour?.id }
}

export function renameTab(state: TabsState, id: string, title: string): TabsState {
  const next = title.trim()
  const current = state.tabs.find((tab) => tab.id === id)
  if (!next || !current || current.title === next) return state
  return {
    ...state,
    tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, title: next } : tab)),
  }
}

/**
 * 写入会话 id 即视为连接成功；传 undefined 表示端口已失效（断线），
 * 标签与终端内容保留，状态由调用方另行设置。
 */
export function setSession(state: TabsState, id: string, sessionId: string | undefined): TabsState {
  if (!state.tabs.some((tab) => tab.id === id)) return state
  return {
    ...state,
    tabs: state.tabs.map((tab) =>
      tab.id === id
        ? { ...tab, sessionId, ...(sessionId ? { status: 'connected' as const, detail: undefined } : {}) }
        : tab,
    ),
  }
}

export function setStatus(state: TabsState, id: string, status: TabStatus, detail?: string): TabsState {
  if (!state.tabs.some((tab) => tab.id === id)) return state
  return {
    ...state,
    tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, status, detail } : tab)),
  }
}

export function setCwd(state: TabsState, id: string, cwd: string): TabsState {
  const current = state.tabs.find((tab) => tab.id === id)
  if (!current || current.cwd === cwd) return state
  return {
    ...state,
    tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, cwd } : tab)),
  }
}

export function findTabBySession(state: TabsState, sessionId: string): Tab | undefined {
  return state.tabs.find((tab) => tab.sessionId === sessionId)
}

/** 文件面板按主机保留实例，这个顺序决定面板的挂载顺序。 */
export function hostIdsOf(state: TabsState): string[] {
  const seen = new Set<string>()
  for (const tab of state.tabs) seen.add(tab.host.id)
  return [...seen]
}
