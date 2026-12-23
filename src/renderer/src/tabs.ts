import type { HostSummary, SessionSnapshot } from '../../shared/ipc'

export type TabStatus = 'connecting' | 'connected' | 'closed' | 'failed'

export type TabKind = 'ssh' | 'local'

/** 本地标签在「按主机」维度里使用的保留值：历史、提示、路径候选因此无需分叉。 */
export const LOCAL_HOST_ID = 'local'
export const LOCAL_TAB_TITLE = '本地终端'
/** 本地会话的默认分组；与标签标题分开，分组是归类，标题是会话名。 */
export const LOCAL_GROUP = 'Local'
/** SSH 会话的固定默认分组；显式输入的分组仍可覆盖，分组不随主机名变化。 */
export const SSH_GROUP = 'SSH'

/** 本地标签的伪主机：真实主机清单里不存在，只用于复用按主机分区的状态。 */
export const LOCAL_HOST: HostSummary = {
  id: LOCAL_HOST_ID,
  name: LOCAL_TAB_TITLE,
  host: 'localhost',
  port: 0,
  username: '',
  authKind: 'password',
  hasStoredSecret: false,
  source: 'manual',
}

export type Tab = {
  id: string
  kind: TabKind
  host: HostSummary
  /** 标签栏显示名，默认取主机名，可重命名。 */
  title: string
  /** 侧栏分组名；新建时由调用方给出，省略则按 `defaultGroup` 推导。 */
  group: string
  status: TabStatus
  /** 失败原因或连接中的补充说明。 */
  detail?: string
  /** 本地标签连接成功后实际运行的 shell 名（pwsh / powershell / cmd / 自定义文件名）。 */
  shellName?: string
  /** 会话建立后由主进程分配；断开重连前会被清掉，标签本身保留。 */
  sessionId?: string
  /** 远端 shell 通过 OSC 7 上报的当前目录，仅用于活动标签的面板跟随。 */
  cwd?: string
  /** 本地会话启动时的工作目录（SSH 标签没有）：OSC 7 缺位时上下文栏的降级来源。 */
  initialCwd?: string
  /** 启动恢复出的当前页允许静默自动尝试一次；缺凭据时不弹框。 */
  autoConnect?: boolean
  /** 快照里的主机已不在主机清单：保留标签用于显示原因，不提供重连。 */
  missingHost?: boolean
}

/** 新建标签的输入：`group` 可省略，`addTab` 会按默认规则补齐。 */
export type TabInput = Omit<Tab, 'group'> & { group?: string }

export type TabsState = {
  tabs: readonly Tab[]
  activeId?: string
}

/** 侧栏分组视图：成员保持标签原有顺序，`count` 供分组标题显示。 */
export type GroupView = {
  name: string
  tabs: Tab[]
  count: number
}

export function initialTabs(): TabsState {
  return { tabs: [], activeId: undefined }
}

export function addTab(state: TabsState, tab: TabInput): TabsState {
  // 同一主机可以开多个标签，标题带上序号，关闭/重命名时才不会认错。
  const group = tab.group ?? defaultGroup(tab.kind)
  return { tabs: [...state.tabs, { ...tab, group, title: uniqueTitle(state.tabs, tab.title) }], activeId: tab.id }
}

/** 追加一个本地终端标签；`id` 可注入，`group` 省略时归入 `Local`。 */
export function addLocalTab(state: TabsState, id: string = crypto.randomUUID(), group: string = LOCAL_GROUP): TabsState {
  return addTab(state, {
    id,
    kind: 'local',
    host: LOCAL_HOST,
    title: LOCAL_TAB_TITLE,
    group,
    status: 'connecting',
  })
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

/** 本地会话建立后记录实际 shell 名，状态栏用它替代伪主机名。 */
export function setShellName(state: TabsState, id: string, shellName: string): TabsState {
  if (!state.tabs.some((tab) => tab.id === id)) return state
  return {
    ...state,
    tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, shellName } : tab)),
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

/** 只在本地会话建立时写入；断线重连沿用首次启动目录，不回到 `~`。 */
export function setInitialCwd(state: TabsState, id: string, cwd: string): TabsState {
  const current = state.tabs.find((tab) => tab.id === id)
  if (!current || current.initialCwd === cwd) return state
  return {
    ...state,
    tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, initialCwd: cwd } : tab)),
  }
}

export function findTabBySession(state: TabsState, sessionId: string): Tab | undefined {
  return state.tabs.find((tab) => tab.sessionId === sessionId)
}

/** 文件面板按主机保留实例；本地标签没有远端主机，不参与。 */
export function hostIdsOf(state: TabsState): string[] {
  const seen = new Set<string>()
  for (const tab of state.tabs) {
    if (tab.kind !== 'ssh') continue
    seen.add(tab.host.id)
  }
  return [...seen]
}

/** 按分组首次出现的顺序聚合标签；空状态没有分组。 */
export function groupsOf(state: TabsState): GroupView[] {
  const groups = new Map<string, Tab[]>()
  for (const tab of state.tabs) {
    const members = groups.get(tab.group)
    if (members) members.push(tab)
    else groups.set(tab.group, [tab])
  }
  return [...groups].map(([name, tabs]) => ({ name, tabs, count: tabs.length }))
}

/** 新建会话的默认分组：本地固定归 Local、SSH 固定归 SSH，不沿用最近分组或主机名。 */
export function defaultGroup(kind: TabKind): string {
  return kind === 'local' ? LOCAL_GROUP : SSH_GROUP
}

/** 只改目标标签的分组；未知 id 或分组未变化时原样返回。 */
export function setGroup(state: TabsState, id: string, group: string): TabsState {
  const current = state.tabs.find((tab) => tab.id === id)
  if (!current || current.group === group) return state
  return {
    ...state,
    tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, group } : tab)),
  }
}

/** 只取重建标签需要的结构字段；状态、cwd、shell 名等瞬态值都不入快照。 */
export function snapshotOf(state: TabsState): SessionSnapshot {
  return {
    tabs: state.tabs.map((tab) =>
      tab.kind === 'ssh'
        ? { id: tab.id, kind: 'ssh', host: tab.host, title: tab.title, group: tab.group }
        : { id: tab.id, kind: 'local', title: tab.title, group: tab.group },
    ),
    activeId: state.tabs.some((tab) => tab.id === state.activeId) ? (state.activeId ?? null) : null,
  }
}

/** 免交互即可拿到凭据的主机：手动条目看已存凭据；ssh-config 有 IdentityFile 时可直接用。 */
export function canAutoConnect(host: HostSummary): boolean {
  if (host.source === 'ssh-config') return host.authKind === 'privateKey'
  return host.hasStoredSecret
}

export const MISSING_HOST_DETAIL = '主机已不在主机清单中'

export function setAutoConnect(state: TabsState, id: string, value: boolean): TabsState {
  const current = state.tabs.find((tab) => tab.id === id)
  if (!current || Boolean(current.autoConnect) === value) return state
  return { ...state, tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, autoConnect: value } : tab)) }
}

/**
 * 从会话快照重建标签：本地标签直接开新 shell；SSH 只有当前页在凭据可免交互取得时自动连，
 * 其余停在已断开等用户点重连。主机已消失的标签保留用于显示原因。
 */
export function restoreTabs(snapshot: SessionSnapshot, hosts: readonly HostSummary[]): TabsState {
  const tabs: Tab[] = []
  for (const saved of snapshot.tabs) {
    if (saved.kind === 'local') {
      tabs.push({
        id: saved.id,
        kind: 'local',
        host: LOCAL_HOST,
        title: saved.title,
        group: saved.group,
        status: 'connecting',
      })
      continue
    }
    if (!saved.host) continue
    const host = hosts.find((candidate) => candidate.id === saved.host?.id)
    if (!host) {
      tabs.push({
        id: saved.id,
        kind: 'ssh',
        host: saved.host,
        title: saved.title,
        group: saved.group,
        status: 'failed',
        detail: MISSING_HOST_DETAIL,
        missingHost: true,
      })
      continue
    }
    tabs.push({ id: saved.id, kind: 'ssh', host, title: saved.title, group: saved.group, status: 'closed' })
  }

  const activeId = tabs.some((tab) => tab.id === snapshot.activeId) ? (snapshot.activeId ?? undefined) : tabs[0]?.id
  const active = tabs.find((tab) => tab.id === activeId)
  if (!active || active.kind !== 'ssh' || active.missingHost || !canAutoConnect(active.host)) {
    return { tabs, activeId }
  }
  return {
    tabs: tabs.map((tab) =>
      tab.id === activeId ? { ...tab, status: 'connecting' as const, autoConnect: true } : tab,
    ),
    activeId,
  }
}
