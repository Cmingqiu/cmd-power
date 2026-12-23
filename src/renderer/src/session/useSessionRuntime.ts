import { useCallback, useEffect, useRef, useState } from 'react'
import { TERMINAL_PORT_CHANNEL, type HostSummary, type TerminalPortHandoff } from '../../../shared/ipc'
import { ApiError, api } from '../api'
import { describeFailure } from '../error-text'
import { PathHistory } from '../path-history'
import {
  activeTab,
  addLocalTab,
  addTab,
  closeTab,
  findTabBySession,
  initialTabs,
  restoreTabs,
  setAutoConnect,
  setCwd,
  setGroup as setGroupState,
  setInitialCwd,
  setSession,
  setShellName,
  setStatus,
  snapshotOf,
  type TabsState,
} from '../tabs'
import type { TerminalHandle } from '../terminal/TerminalView'

/** 等待凭据期间仍算「连接中」，但不再重复发起连接。 */
const WAITING_CREDENTIAL = '等待输入凭据'

/**
 * 会话运行时：标签、连接、凭据、端口接线、OSC7 目录、关闭与重连。
 * 从 App.tsx 原样搬出，函数体与副作用依赖保持不变。
 */
export function useSessionRuntime() {
  const [tabs, setTabs] = useState<TabsState>(initialTabs)
  const [hydrated, setHydrated] = useState(false)
  const [homeDirs, setHomeDirs] = useState<Record<string, string>>({})
  const [pendingCloseTabId, setPendingCloseTabId] = useState<string | null>(null)
  const [credential, setCredential] = useState<{ tabId: string; host: HostSummary } | null>(null)
  const [portsVersion, setPortsVersion] = useState(0)

  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const pathHistoryRef = useRef(new PathHistory())
  const portsRef = useRef(new Map<string, MessagePort>())
  const terminalRefs = useRef(new Map<string, TerminalHandle>())
  /** 已发起过 openSession 的标签，避免 effect 重复触发连接。 */
  const startedRef = useRef(new Set<string>())
  /** 已取过远端家目录的会话，避免重复请求。 */
  const homeFetchedRef = useRef(new Set<string>())
  /** 已经把端口接到终端的会话。 */
  const attachedRef = useRef(new Set<string>())
  /** 启动恢复只发起一次；StrictMode 下 effect 会执行两遍，用 ref 挡住第二次。 */
  const bootstrappedRef = useRef(false)
  /** 上一次写给主进程的快照序列化结果：值没变就不重复落盘。 */
  const lastSavedSnapshotRef = useRef<string | null>(null)

  const active = activeTab(tabs)

  // 启动时先读会话快照再决定标签：null 是首次启动（照旧开一个本地终端），空 tabs 是用户上次关光了。
  useEffect(() => {
    if (bootstrappedRef.current) return
    bootstrappedRef.current = true
    void (async () => {
      let next: TabsState
      try {
        const snapshot = await api.sessionState.get()
        if (snapshot === null) {
          next = addLocalTab(initialTabs())
        } else if (snapshot.tabs.length === 0) {
          next = { tabs: [], activeId: undefined }
        } else {
          // 主机清单读不到时退回快照里的主机信息：一次清单读取失败不能把这批会话冲掉。
          const hosts = await api
            .listHosts()
            .catch(() => snapshot.tabs.flatMap((tab) => (tab.host ? [tab.host] : [])))
          next = restoreTabs(snapshot, hosts)
        }
      } catch {
        // 只有快照本身读不到才按首次启动处理：应用照常可用，下一次变化会重新写盘。
        next = addLocalTab(initialTabs())
      }
      // 恢复完成前用户已经新建了标签的话，不拿旧快照盖掉它。
      setTabs((current) => (current.tabs.length > 0 ? current : next))
      setHydrated(true)
    })()
  }, [])

  // 每次清单变化就写盘；状态、cwd 等瞬态字段不在快照里，不会触发写入。恢复完成前绝不写。
  useEffect(() => {
    if (!hydrated) return
    const snapshot = snapshotOf(tabs)
    const key = JSON.stringify(snapshot)
    if (lastSavedSnapshotRef.current === key) return
    lastSavedSnapshotRef.current = key
    void api.sessionState.save(snapshot).catch(() => {
      // 写失败不打断会话；清掉记录，让下一次清单变化再试。
      if (lastSavedSnapshotRef.current === key) lastSavedSnapshotRef.current = null
    })
  }, [hydrated, tabs])

  // 端口由 preload 用 window.postMessage 转交，这里校验来源并缓存，等标签拿到 sessionId 再接线。
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      if (event.source !== window) return
      const handoff = event.data as TerminalPortHandoff | undefined
      if (handoff?.type !== TERMINAL_PORT_CHANNEL || !handoff.sessionId) return
      const port = event.ports[0]
      if (!port) return
      portsRef.current.set(handoff.sessionId, port)
      setPortsVersion((version) => version + 1)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  // 目录事件只认会话 id：非活动标签只更新缓存，面板只消费活动标签的 cwd。
  useEffect(() => {
    return api.onSessionCwd((event) => {
      setTabs((current) => {
        const tab = findTabBySession(current, event.sessionId)
        if (!tab) return current
        // cwd 也是路径候选的来源：用户切到过的目录才算「已知路径」。
        pathHistoryRef.current.record(tab.host.id, [{ path: event.path, isDir: true }])
        return setCwd(current, tab.id, event.path)
      })
    })
  }, [])

  // 连接建立后取一次远端家目录，供 `~` 路径候选使用；失败就静默禁用这个来源。
  useEffect(() => {
    for (const tab of tabs.tabs) {
      if (tab.status !== 'connected' || !tab.sessionId) continue
      const sessionId = tab.sessionId
      if (homeFetchedRef.current.has(sessionId)) continue
      homeFetchedRef.current.add(sessionId)
      void api
        .homeDir(sessionId)
        .then((path) => {
          if (path) setHomeDirs((current) => ({ ...current, [sessionId]: path }))
        })
        .catch(() => {})
    }
  }, [tabs])

  const attempt = useCallback(async (tabId: string, password?: string, silentAuto = false): Promise<void> => {
    const tab = tabsRef.current.tabs.find((item) => item.id === tabId)
    if (!tab) return
    // 必须是该标签自己已挂载的终端尺寸，窗口缩放后新标签才能拿到真实行列数。
    const size = terminalRefs.current.get(tabId)?.getSize() ?? { cols: 100, rows: 30 }
    setTabs((current) => setStatus(current, tabId, 'connecting'))
    try {
      let sessionId: string
      let shellName: string | undefined
      /** 本地会话启动目录；SSH 标签没有初始目录，路径降级由上下文栏补 `~`。 */
      let initialCwd: string | undefined
      if (tab.kind === 'local') {
        const opened = await api.openLocalSession({ cols: size.cols, rows: size.rows })
        sessionId = opened.sessionId
        shellName = opened.shellName
        initialCwd = opened.cwd
      } else {
        const opened = await api.openSession({
          hostId: tab.host.id,
          cols: size.cols,
          rows: size.rows,
          password,
        })
        sessionId = opened.sessionId
      }
      // 连接过程中用户可能已经关掉这个标签，这时会话没人接管，直接收掉。
      if (!tabsRef.current.tabs.some((item) => item.id === tabId)) {
        void api.closeSession(sessionId).catch(() => {})
        return
      }
      setTabs((current) => {
        const connected = setAutoConnect(setSession(current, tabId, sessionId), tabId, false)
        const named = shellName ? setShellName(connected, tabId, shellName) : connected
        return initialCwd ? setInitialCwd(named, tabId, initialCwd) : named
      })
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'E_AUTH_REQUIRED') {
        if (silentAuto) {
          // 启动自动尝试不弹凭据框：退回「已断开」，等用户自己点重连。
          setTabs((current) => setAutoConnect(setStatus(current, tabId, 'closed'), tabId, false))
          return
        }
        setTabs((current) => setStatus(current, tabId, 'connecting', WAITING_CREDENTIAL))
        setCredential({ tabId, host: tab.host })
        return
      }
      setTabs((current) => setAutoConnect(setStatus(current, tabId, 'failed', describeFailure(caught)), tabId, false))
    }
  }, [])

  // 新标签挂载完成后用它的真实尺寸启动会话（effect 在子组件挂载之后执行）。
  useEffect(() => {
    for (const tab of tabs.tabs) {
      if (tab.status !== 'connecting' || tab.sessionId || tab.detail === WAITING_CREDENTIAL) continue
      if (startedRef.current.has(tab.id)) continue
      startedRef.current.add(tab.id)
      void attempt(tab.id, undefined, tab.autoConnect === true)
    }
  }, [tabs, attempt])

  // 端口可能先于会话结果到达，所以 tabs 与 portsVersion 都是依赖。
  useEffect(() => {
    for (const tab of tabs.tabs) {
      if (!tab.sessionId || attachedRef.current.has(tab.sessionId)) continue
      const port = portsRef.current.get(tab.sessionId)
      const handle = terminalRefs.current.get(tab.id)
      if (!port || !handle) continue
      portsRef.current.delete(tab.sessionId)
      attachedRef.current.add(tab.sessionId)
      handle.attach(port)
    }
  }, [tabs, portsVersion])

  // 切标签后把焦点还给终端，否则键入会落在旧标签上。
  useEffect(() => {
    if (tabs.activeId) terminalRefs.current.get(tabs.activeId)?.focus()
  }, [tabs.activeId])

  const openTab = useCallback((host: HostSummary, group?: string): void => {
    setTabs((current) =>
      addTab(current, {
        id: crypto.randomUUID(),
        kind: 'ssh',
        host,
        title: host.name,
        group,
        status: 'connecting',
      }),
    )
  }, [])

  const openLocalTab = useCallback((group?: string): void => {
    setTabs((current) => addLocalTab(current, crypto.randomUUID(), group))
  }, [])

  const reconnect = useCallback((tabId: string): void => {
    startedRef.current.delete(tabId)
    setTabs((current) =>
      setAutoConnect(setStatus(setSession(current, tabId, undefined), tabId, 'connecting'), tabId, false),
    )
  }, [])

  const finalizeClose = useCallback((tabId: string): void => {
    const tab = tabsRef.current.tabs.find((item) => item.id === tabId)
    if (!tab) return
    startedRef.current.delete(tabId)
    if (tab.sessionId) {
      attachedRef.current.delete(tab.sessionId)
      const pending = portsRef.current.get(tab.sessionId)
      if (pending) {
        portsRef.current.delete(tab.sessionId)
        pending.close()
      }
      void api.closeSession(tab.sessionId).catch(() => {})
    }
    setTabs((current) => closeTab(current, tabId))
  }, [])

  /** 关标签前先确认是否有未完成的上传/下载；有就弹确认，确认后取消传输再关。 */
  const closeTabById = useCallback(
    async (tabId: string): Promise<void> => {
      const tab = tabsRef.current.tabs.find((item) => item.id === tabId)
      if (!tab) return
      if (tab.sessionId) {
        const active = await api.hasActiveTransfers(tab.sessionId).catch(() => 0)
        if (active > 0) {
          setPendingCloseTabId(tabId)
          return
        }
      }
      finalizeClose(tabId)
    },
    [finalizeClose],
  )

  const setGroup = useCallback((tabId: string, group: string): void => {
    setTabs((current) => setGroupState(current, tabId, group))
  }, [])

  return {
    tabs,
    hydrated,
    setTabs,
    active,
    tabsRef,
    attachedRef,
    terminalRefs,
    pathHistoryRef,
    homeDirs,
    pendingCloseTabId,
    setPendingCloseTabId,
    credential,
    setCredential,
    attempt,
    openTab,
    openLocalTab,
    closeTab: closeTabById,
    reconnect,
    finalizeClose,
    setGroup,
  }
}
