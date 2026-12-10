import { useCallback, useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import {
  DEFAULT_APP_SETTINGS,
  FILE_PANEL_DEFAULT_WIDTH,
  FILE_PANEL_MIN_WIDTH,
  TERMINAL_PORT_CHANNEL,
  type AddHostInput,
  type AppSettings,
  type HistoryEntryDto,
  type HostKeyPromptPayload,
  type HostSummary,
  type SettingsPatch,
  type TerminalPortHandoff,
} from '../../shared/ipc'
import { ApiError, api } from './api'
import { ConfirmDialog, HostKeyDialog, HostsDialog, PasswordDialog } from './dialogs'
import { describeFailure } from './error-text'
import FilePanel from './FilePanel'
import { clampFilePanelWidth, filePanelMaxWidth } from './file-panel-width'
import { decideRecord } from './hints/history-rules'
import KnownHostsDialog from './KnownHostsDialog'
import { PathHistory } from './path-history'
import SessionSidebar from './SessionSidebar'
import SettingsDialog from './SettingsDialog'
import {
  activateTab,
  activeTab,
  addLocalTab,
  addTab,
  closeTab,
  findTabBySession,
  hostIdsOf,
  initialTabs,
  renameTab,
  setCwd,
  setSession,
  setShellName,
  setStatus,
  type TabStatus,
  type TabsState,
} from './tabs'
import TerminalView, { type TerminalHandle } from './terminal/TerminalView'

type Status = TabStatus | 'idle'

type AppInfoView = { version: string; platform: string; electron: string }

const STATUS_TEXT: Record<Status, string> = {
  idle: '未连接',
  connecting: '连接中…',
  connected: '已连接',
  closed: '已断开',
  failed: '连接失败',
}

/** 等待凭据期间仍算「连接中」，但不再重复发起连接。 */
const WAITING_CREDENTIAL = '等待输入凭据'

/** 分隔条方向键每次微调的像素数。 */
const SPLITTER_STEP = 16

type SplitterDrag = {
  pointerId: number
  startX: number
  startWidth: number
  /** rAF 句柄，0 表示当前没有待执行的帧。 */
  frame: number
  /** 最新一次 pointermove 算出的宽度，等下一帧再写进 state。 */
  pending: number
}

export default function App() {
  const [info, setInfo] = useState<AppInfoView | null>(null)
  const [hosts, setHosts] = useState<HostSummary[]>([])
  const [dialogOpen, setDialogOpen] = useState(false)
  const [knownHostsOpen, setKnownHostsOpen] = useState(false)
  const [tabs, setTabs] = useState<TabsState>(initialTabs)
  const [hostKey, setHostKey] = useState<HostKeyPromptPayload | null>(null)
  const [credential, setCredential] = useState<{ tabId: string; host: HostSummary } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [portsVersion, setPortsVersion] = useState(0)
  const [history, setHistory] = useState<HistoryEntryDto[]>([])
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [homeDirs, setHomeDirs] = useState<Record<string, string>>({})
  const [pendingCloseTabId, setPendingCloseTabId] = useState<string | null>(null)
  const workspaceRef = useRef<HTMLElement>(null)
  const [panelWidth, setPanelWidth] = useState(FILE_PANEL_DEFAULT_WIDTH)
  /** 工作区宽度（已扣掉会话栏）：文件面板的上限按它算，侧栏收起、窗口缩放都自动跟随。 */
  const [workspaceWidth, setWorkspaceWidth] = useState(() => window.innerWidth)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)

  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const historyRef = useRef(history)
  historyRef.current = history
  const pathHistoryRef = useRef(new PathHistory())
  const portsRef = useRef(new Map<string, MessagePort>())
  const terminalRefs = useRef(new Map<string, TerminalHandle>())
  /** 已发起过 openSession 的标签，避免 effect 重复触发连接。 */
  const startedRef = useRef(new Set<string>())
  /** 已取过远端家目录的会话，避免重复请求。 */
  const homeFetchedRef = useRef(new Set<string>())
  /** 已经把端口接到终端的会话。 */
  const attachedRef = useRef(new Set<string>())
  /** 分隔条拖动中的临时状态；不在 React state 里，避免 pointermove 逐帧触发渲染。 */
  const splitterDragRef = useRef<SplitterDrag | null>(null)
  /** 拖动期间挂在 window 上的监听：拖出分隔条、指针捕获丢失后仍能收到移动与抬起。 */
  const splitterDragListenersRef = useRef<{
    move: (event: PointerEvent) => void
    end: (event: PointerEvent) => void
  } | null>(null)
  /** 启动自动开本地标签只做一次；StrictMode 下 effect 会执行两遍，用 ref 挡住第二次。 */
  const bootstrappedRef = useRef(false)

  const active = activeTab(tabs)
  const status: Status = active?.status ?? 'idle'
  const statusDetail = active ? (active.detail ?? active.shellName ?? active.host.name) : undefined
  const panelWidthMax = filePanelMaxWidth(workspaceWidth)
  const effectivePanelWidth = clampFilePanelWidth(panelWidth, workspaceWidth)

  /** 只由弹窗内的操作触发刷新：失败上抛，由弹窗就地显示原因（全屏遮罩会盖住全局错误条）。 */
  const refreshHosts = useCallback(async (): Promise<void> => {
    setHosts(await api.listHosts())
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const view = await api.appInfo()
        if (!cancelled) setInfo(view)
      } catch {
        // 版本信息拿不到不影响主流程。
      }
      try {
        const list = await api.listHosts()
        if (!cancelled) setHosts(list)
      } catch (caught) {
        if (!cancelled) setError(describeFailure(caught))
      }
      try {
        const entries = await api.history.list()
        if (!cancelled) setHistory(entries)
      } catch {
        // 历史读不到只影响提示，不影响终端。
      }
      try {
        const loaded = await api.settings.get()
        if (!cancelled) {
          setSettings(loaded)
          // 收起状态只在启动读回时应用：之后的切换以本地状态为准，避免 IPC 回显把快速连点拽回去。
          setSidebarCollapsed(loaded.sidebarCollapsed)
        }
      } catch {
        // 设置读不到就用出厂值。
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // 启动时没有标签就先给一个本地终端：用户打开应用即可敲命令。
  useEffect(() => {
    if (bootstrappedRef.current) return
    bootstrappedRef.current = true
    setTabs((current) => (current.tabs.length === 0 ? addLocalTab(current) : current))
  }, [])

  // 设置是宽度的唯一真值：启动读回、落盘回显都从这里同步到本地状态。
  useEffect(() => {
    setPanelWidth(settings.filePanelWidth)
  }, [settings.filePanelWidth])

  // 面板上限依赖工作区宽度：侧栏收起、窗口缩放都会改变它，统一交给观察者。
  useEffect(() => {
    const element = workspaceRef.current
    if (!element) return
    const measure = (): void => setWorkspaceWidth(element.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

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

  useEffect(() => api.onHostKeyPrompt(setHostKey), [])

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

  const attempt = useCallback(async (tabId: string, password?: string): Promise<void> => {
    const tab = tabsRef.current.tabs.find((item) => item.id === tabId)
    if (!tab) return
    // 必须是该标签自己已挂载的终端尺寸，窗口缩放后新标签才能拿到真实行列数。
    const size = terminalRefs.current.get(tabId)?.getSize() ?? { cols: 100, rows: 30 }
    setTabs((current) => setStatus(current, tabId, 'connecting'))
    try {
      let sessionId: string
      let shellName: string | undefined
      if (tab.kind === 'local') {
        const opened = await api.openLocalSession({ cols: size.cols, rows: size.rows })
        sessionId = opened.sessionId
        shellName = opened.shellName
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
        const connected = setSession(current, tabId, sessionId)
        return shellName ? setShellName(connected, tabId, shellName) : connected
      })
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'E_AUTH_REQUIRED') {
        setTabs((current) => setStatus(current, tabId, 'connecting', WAITING_CREDENTIAL))
        setCredential({ tabId, host: tab.host })
        return
      }
      setTabs((current) => setStatus(current, tabId, 'failed', describeFailure(caught)))
    }
  }, [])

  // 新标签挂载完成后用它的真实尺寸启动会话（effect 在子组件挂载之后执行）。
  useEffect(() => {
    for (const tab of tabs.tabs) {
      if (tab.status !== 'connecting' || tab.sessionId || tab.detail === WAITING_CREDENTIAL) continue
      if (startedRef.current.has(tab.id)) continue
      startedRef.current.add(tab.id)
      void attempt(tab.id)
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

  const openTab = useCallback((host: HostSummary): void => {
    setTabs((current) =>
      addTab(current, {
        id: crypto.randomUUID(),
        kind: 'ssh',
        host,
        title: host.name,
        status: 'connecting',
      }),
    )
  }, [])

  const openLocalTab = useCallback((): void => {
    setTabs((current) => addLocalTab(current))
  }, [])

  const reconnect = useCallback((tabId: string): void => {
    startedRef.current.delete(tabId)
    setTabs((current) => setStatus(setSession(current, tabId, undefined), tabId, 'connecting'))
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

  const updateSettings = useCallback((patch: SettingsPatch): void => {
    void api.settings
      .update(patch)
      .then(setSettings)
      .catch((caught) => setError(describeFailure(caught)))
  }, [])

  /** 收起先落到本地状态，再写设置：IPC 往返期间不等界面。 */
  const updateSidebarCollapsed = useCallback(
    (collapsed: boolean): void => {
      setSidebarCollapsed(collapsed)
      updateSettings({ sidebarCollapsed: collapsed })
    },
    [updateSettings],
  )

  const toggleSidebar = useCallback((): void => {
    updateSidebarCollapsed(!sidebarCollapsed)
  }, [sidebarCollapsed, updateSidebarCollapsed])

  // Ctrl+Shift+B 收起/展开会话栏；不用 Ctrl+B，那是 tmux 的前缀键。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!event.ctrlKey || !event.shiftKey || event.altKey) return
      if (event.key.toLowerCase() !== 'b') return
      event.preventDefault()
      toggleSidebar()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toggleSidebar])

  /** 宽度只有拖动结束/键盘/双击落定时才写盘，拖动过程中只改本地状态。 */
  const commitPanelWidth = useCallback(
    (next: number): void => {
      const clamped = clampFilePanelWidth(next, workspaceWidth)
      setPanelWidth(clamped)
      if (clamped !== settings.filePanelWidth) updateSettings({ filePanelWidth: clamped })
    },
    [settings.filePanelWidth, updateSettings, workspaceWidth],
  )

  const detachSplitterDragListeners = useCallback((): void => {
    const listeners = splitterDragListenersRef.current
    if (!listeners) return
    window.removeEventListener('pointermove', listeners.move)
    window.removeEventListener('pointerup', listeners.end)
    window.removeEventListener('pointercancel', listeners.end)
    splitterDragListenersRef.current = null
  }, [])

  // App 常驻不会卸载，这里只是兜底：卸载/热更新后不留 window 监听。
  useEffect(() => () => detachSplitterDragListeners(), [detachSplitterDragListeners])

  const startSplitterDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault()
    event.currentTarget.focus()
    const drag: SplitterDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: effectivePanelWidth,
      frame: 0,
      pending: effectivePanelWidth,
    }
    splitterDragRef.current = drag

    // 监听挂在 window 上而不是靠指针捕获：捕获在合成输入下可能丢，拖动就会在指针离开 5px 分隔条时失去后续事件。
    const move = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== drag.pointerId) return
      drag.pending = clampFilePanelWidth(drag.startWidth - (moveEvent.clientX - drag.startX), workspaceWidth)
      if (drag.frame !== 0) return
      drag.frame = window.requestAnimationFrame(() => {
        drag.frame = 0
        setPanelWidth(drag.pending)
      })
    }

    const end = (endEvent: PointerEvent): void => {
      if (endEvent.pointerId !== drag.pointerId) return
      if (splitterDragRef.current !== drag) return
      detachSplitterDragListeners()
      splitterDragRef.current = null
      if (drag.frame !== 0) {
        window.cancelAnimationFrame(drag.frame)
        drag.frame = 0
      }
      commitPanelWidth(drag.pending)
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    splitterDragListenersRef.current = { move, end }
  }

  const onSplitterKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    commitPanelWidth(effectivePanelWidth + (event.key === 'ArrowLeft' ? SPLITTER_STEP : -SPLITTER_STEP))
  }

  const clearHistory = useCallback((): void => {
    void api.history
      .clear()
      .then(() => setHistory([]))
      .catch((caught) => setError(describeFailure(caught)))
  }, [])

  const clearHostHistory = useCallback((hostId: string): void => {
    void api.history
      .clearHost(hostId)
      .then(() => api.history.list())
      .then(setHistory)
      .catch((caught) => setError(describeFailure(caught)))
  }, [])

  /** 只有回显对齐模型确认整行都被回显过才会走到这里；空格开头与暂停由纯规则再筛一次。 */
  const recordCommand = useCallback(
    (hostId: string, line: string): void => {
      const decision = decideRecord({ line, fullyEchoed: true, hostId, paused: settings.historyPaused })
      if (!decision.record) return
      void api.history
        .record({ command: decision.command, hostId: decision.hostId })
        .then(setHistory)
        .catch(() => {})
    },
    [settings.historyPaused],
  )

  const addHost = useCallback(
    async (input: AddHostInput): Promise<void> => {
      await api.addHost(input)
      await refreshHosts()
    },
    [refreshHosts],
  )

  const removeHost = useCallback(
    async (hostId: string): Promise<void> => {
      await api.removeHost(hostId)
      await refreshHosts()
    },
    [refreshHosts],
  )

  const renameHost = useCallback(
    async (hostId: string, name: string): Promise<void> => {
      await api.setHostAlias(hostId, name)
      await refreshHosts()
    },
    [refreshHosts],
  )

  const answerHostKey = (accepted: boolean): void => {
    const prompt = hostKey
    setHostKey(null)
    if (!prompt) return
    void api.answerHostKey({ requestId: prompt.requestId, accepted }).catch(() => {})
  }

  const hostIds = hostIdsOf(tabs)
  /** 有 SSH 主机就挂载面板：按主机实例常挂载，切到本地标签再切回时浏览状态不丢。 */
  const hasFilePanel = hostIds.length > 0
  /** 只有活动标签是 SSH 时才显示；本地标签下隐藏面板与分隔条，终端占满。 */
  const showFilePanel = active?.kind === 'ssh'

  return (
    <div className="app">
      <header className="titlebar">
        <button
          type="button"
          className="titlebar__toggle"
          aria-label={sidebarCollapsed ? '展开会话栏' : '收起会话栏'}
          aria-expanded={!sidebarCollapsed}
          aria-controls="sessions-sidebar"
          title={sidebarCollapsed ? '展开会话栏 (Ctrl+Shift+B)' : '收起会话栏 (Ctrl+Shift+B)'}
          onClick={toggleSidebar}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <rect x="2" y="3" width="12" height="10" rx="2" />
            <path d="M6.5 3v10" />
          </svg>
        </button>
        <span className="brand">cmdpower</span>
        <span className={`status status--${status}`} data-status={status}>
          {STATUS_TEXT[status]}
          {statusDetail ? ` · ${statusDetail}` : ''}
        </span>
        {(status === 'closed' || status === 'failed') && active && (
          <button type="button" className="titlebar__button" onClick={() => reconnect(active.id)}>
            {active.kind === 'local' ? '重开' : '重连'}
          </button>
        )}
        <span className="titlebar__spacer" />
        {info && (
          <span className="meta">
            v{info.version} · {info.platform} · Electron {info.electron}
          </span>
        )}
        <button type="button" className="titlebar__button" onClick={() => setSettingsOpen(true)}>
          设置
        </button>
        <button type="button" className="titlebar__button" onClick={() => setDialogOpen(true)}>
          主机
        </button>
      </header>

      <div className="app__body">
        <SessionSidebar
          tabs={tabs.tabs}
          activeId={tabs.activeId}
          collapsed={sidebarCollapsed}
          onActivate={(id) => setTabs((current) => activateTab(current, id))}
          onClose={closeTabById}
          onRename={(id, title) => setTabs((current) => renameTab(current, id, title))}
          onNew={() => setDialogOpen(true)}
        />

        <div className="app__main">
          {error && (
            <div className="banner banner--error" role="alert">
              {error}
              <button type="button" onClick={() => setError(null)}>
                关闭
              </button>
            </div>
          )}

          <main
            ref={workspaceRef}
            className="workspace"
            style={
              hasFilePanel
                ? {
                    gridTemplateColumns: showFilePanel
                      ? `minmax(0, 1fr) auto ${effectivePanelWidth}px`
                      : 'minmax(0, 1fr)',
                  }
                : undefined
            }
          >
            <section className="terminal-pane" aria-label="终端">
              <div className="terminal-stack">
                {tabs.tabs.map((tab) => {
                  const visible = tab.id === tabs.activeId
                  return (
                    <div
                      key={tab.id}
                      className={`terminal-layer${visible ? ' terminal-layer--active' : ''}`}
                      aria-hidden={!visible}
                    >
                      <TerminalView
                        ref={(handle) => {
                          if (handle) terminalRefs.current.set(tab.id, handle)
                          else terminalRefs.current.delete(tab.id)
                        }}
                        hostId={tab.host.id}
                        settings={settings}
                        homeDir={tab.sessionId ? homeDirs[tab.sessionId] : undefined}
                        historyEntries={() => historyRef.current}
                        pathEntries={(hostId) => pathHistoryRef.current.forHost(hostId)}
                        onCommandCommitted={(line) => recordCommand(tab.host.id, line)}
                        onResize={() => {}}
                        onRemoteClose={() => {
                          const current = tabsRef.current.tabs.find((item) => item.id === tab.id)
                          if (!current) return
                          if (current.sessionId) attachedRef.current.delete(current.sessionId)
                          setTabs((state) => setSession(setStatus(state, tab.id, 'closed'), tab.id, undefined))
                        }}
                      />
                    </div>
                  )
                })}
              </div>
              {tabs.tabs.length === 0 && (
                <div className="terminal-hint">
                  点击左侧「新建会话」选择主机，或从「主机」对话框开一个本地终端。
                </div>
              )}
            </section>
            {hasFilePanel && (
              <>
                {showFilePanel && (
                  <div
                    className="workspace__splitter"
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="调整文件面板宽度"
                    aria-valuenow={Math.round(effectivePanelWidth)}
                    aria-valuemin={FILE_PANEL_MIN_WIDTH}
                    aria-valuemax={panelWidthMax}
                    tabIndex={0}
                    onPointerDown={startSplitterDrag}
                    onDoubleClick={() => commitPanelWidth(FILE_PANEL_DEFAULT_WIDTH)}
                    onKeyDown={onSplitterKeyDown}
                  />
                )}
                {/* 常挂载只隐藏：切回 SSH 标签时展开链与暂停跟随不丢；display:none 同时移出可访问性树。 */}
                <aside className="file-pane" aria-label="远程文件" style={showFilePanel ? undefined : { display: 'none' }}>
                  {hostIds.map((hostId) => {
                    const hostTabs = tabs.tabs.filter((tab) => tab.host.id === hostId)
                    const activeForHost = active?.host.id === hostId ? active : undefined
                    // 同一主机共享连接，活动标签正在重连时先用同主机其它标签的会话撑住面板。
                    const sessionId = activeForHost?.sessionId ?? hostTabs.find((tab) => tab.sessionId)?.sessionId
                    const visible = Boolean(activeForHost)
                    return (
                      <div
                        key={hostId}
                        className="file-pane__host"
                        data-host-id={hostId}
                        aria-hidden={!visible}
                        style={{ display: visible ? 'block' : 'none' }}
                      >
                        <FilePanel
                          sessionId={sessionId}
                          cwd={activeForHost?.cwd}
                          connectionState={activeForHost?.status ?? 'connecting'}
                          followEnabled={settings.followEnabled}
                          onPathsVisited={(visits) => pathHistoryRef.current.record(hostId, visits)}
                        />
                      </div>
                    )
                  })}
                </aside>
              </>
            )}
          </main>
        </div>
      </div>

      {dialogOpen && (
        <HostsDialog
          hosts={hosts}
          onAdd={addHost}
          onRemove={removeHost}
          onRename={renameHost}
          onConnect={(host) => {
            setDialogOpen(false)
            openTab(host)
          }}
          onLocal={() => {
            setDialogOpen(false)
            openLocalTab()
          }}
          onKnownHosts={() => {
            setDialogOpen(false)
            setKnownHostsOpen(true)
          }}
          onClose={() => setDialogOpen(false)}
        />
      )}

      {settingsOpen && (
        <SettingsDialog
          settings={settings}
          hosts={hosts}
          onChange={updateSettings}
          onClearHistory={clearHistory}
          onClearHostHistory={clearHostHistory}
          onKnownHosts={() => {
            setSettingsOpen(false)
            setKnownHostsOpen(true)
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {knownHostsOpen && <KnownHostsDialog onClose={() => setKnownHostsOpen(false)} />}

      {pendingCloseTabId && (
        <ConfirmDialog
          title="关闭会话"
          message="该会话还有未完成的上传或下载，关闭会取消这些传输。仍要关闭吗？"
          confirmText="取消传输并关闭"
          onCancel={() => setPendingCloseTabId(null)}
          onConfirm={() => {
            const tabId = pendingCloseTabId
            setPendingCloseTabId(null)
            const tab = tabsRef.current.tabs.find((item) => item.id === tabId)
            if (tab?.sessionId) void api.cancelSessionTransfers(tab.sessionId).catch(() => {})
            finalizeClose(tabId)
          }}
        />
      )}

      {hostKey && <HostKeyDialog prompt={hostKey} onAnswer={answerHostKey} />}

      {credential && (
        <PasswordDialog
          hostName={credential.host.name}
          onCancel={() => {
            const pending = credential
            setCredential(null)
            finalizeClose(pending.tabId)
          }}
          onSubmit={(password) => {
            const pending = credential
            setCredential(null)
            void attempt(pending.tabId, password)
          }}
        />
      )}
    </div>
  )
}
