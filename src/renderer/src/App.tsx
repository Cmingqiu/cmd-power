import { useCallback, useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import {
  DEFAULT_APP_SETTINGS,
  FILE_PANEL_DEFAULT_WIDTH,
  FILE_PANEL_MIN_WIDTH,
  RAIL_DEFAULT_WIDTH,
  type AddHostInput,
  type AppSettings,
  type HistoryEntryDto,
  type HostKeyPromptPayload,
  type HostSummary,
  type MetricSource,
  type MetricsTarget,
  type SettingsPatch,
} from '../../shared/ipc'
import { api } from './api'
import { ConfirmDialog, HostKeyDialog, HostsDialog, PasswordDialog } from './dialogs'
import { describeFailure } from './error-text'
import FilesPane from './files/FilesPane'
import FilesStrip from './files/FilesStrip'
import { paneInputFor } from './files/pane-input'
import { resolveLocalRoot } from './files/source-local'
import { useGitStatus } from './files/use-git-status'
import { clampFilePanelWidth, filePanelMaxWidth } from './file-panel-width'
import { decideRecord } from './hints/history-rules'
import KnownHostsDialog from './KnownHostsDialog'
import { detachPointerDrag, startPointerDrag, type PointerDragListeners } from './pointer-drag'
import { clampRailWidth } from './rail-width'
import { useSessionRuntime } from './session/useSessionRuntime'
import AppShell from './shell/AppShell'
import ContextBar, { STATE_TEXT } from './shell/ContextBar'
import Rail from './shell/rail/Rail'
import StatusBar from './shell/StatusBar'
import SettingsDialog from './SettingsDialog'
import {
  activateTab,
  defaultGroup,
  hostIdsOf,
  LOCAL_HOST_ID,
  renameTab,
  setSession,
  setStatus,
} from './tabs'
import TerminalView from './terminal/TerminalView'
import SafetyDialog from './updates/SafetyDialog'
import UpdateToast from './updates/UpdateToast'
import { useUpdateUi } from './updates/useUpdateUi'

/** 分隔条方向键每次微调的像素数。 */
const RESIZE_STEP = 16

/** 设置写盘重试上限：Windows 上临时文件 rename 偶发 EPERM（杀软/索引短暂占用目标文件）。 */
const SETTINGS_WRITE_ATTEMPTS = 3

/** 同一笔设置失败后短暂等待再重试，重试仍是同一份 patch，合并语义不变。 */
async function writeSettings(patch: SettingsPatch, attempt = 1): Promise<AppSettings> {
  try {
    return await api.settings.update(patch)
  } catch (caught) {
    if (attempt >= SETTINGS_WRITE_ATTEMPTS) throw caught
    await new Promise((resolve) => setTimeout(resolve, 100 * attempt))
    return writeSettings(patch, attempt + 1)
  }
}

export default function App() {
  const {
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
    closeTab,
    reconnect,
    finalizeClose,
    setGroup,
  } = useSessionRuntime()
  const [hosts, setHosts] = useState<HostSummary[]>([])
  const [dialogOpen, setDialogOpen] = useState(false)
  const [knownHostsOpen, setKnownHostsOpen] = useState(false)
  const [hostKey, setHostKey] = useState<HostKeyPromptPayload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [history, setHistory] = useState<HistoryEntryDto[]>([])
  const [settings, setSettings] = useState<AppSettings>(() => ({
    ...DEFAULT_APP_SETTINGS,
    // preload 已按已保存主题写好根属性；首屏沿用它，避免用出厂深色覆盖后再跳浅色。
    theme: document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
  }))
  const [settingsOpen, setSettingsOpen] = useState(false)
  const workspaceRef = useRef<HTMLElement>(null)
  const [panelWidth, setPanelWidth] = useState(FILE_PANEL_DEFAULT_WIDTH)
  /** 工作区宽度（已扣掉会话栏）：文件面板的上限按它算，侧栏收起、窗口缩放都自动跟随。 */
  const [workspaceWidth, setWorkspaceWidth] = useState(() => window.innerWidth)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  /** 文件面板是否折叠成 40px 窄条；与 `filesCollapsed` 设置同步。 */
  const [filesCollapsed, setFilesCollapsed] = useState(false)
  /** 本地会话的面板根：异步解析（启动目录 → 家目录），没拿到之前本地面板保持隐藏。 */
  const [localRoot, setLocalRoot] = useState<string | undefined>(undefined)
  /** 会话栏宽度：拖动中随预览更新，松手/键盘/双击才写盘。 */
  const [railWidth, setRailWidth] = useState(DEFAULT_APP_SETTINGS.railWidth)
  const updates = useUpdateUi()
  /** 每个文件面板各自报告当前编辑弹框的草稿状态；多个主机/本地面板并存时按键汇总。 */
  const [dirtyPanes, setDirtyPanes] = useState<Set<string>>(() => new Set())
  const reportDraft = useCallback((paneKey: string, dirty: boolean): void => {
    setDirtyPanes((previous) => {
      if (previous.has(paneKey) === dirty) return previous
      const next = new Set(previous)
      if (dirty) next.add(paneKey)
      else next.delete(paneKey)
      return next
    })
  }, [])
  const connectedTerminals = tabs.tabs.filter((tab) => tab.status === 'connected').length
  const unsavedDrafts = dirtyPanes.size

  useEffect(() => {
    void api.updates.setBlockers({ connectedTerminals, unsavedDrafts }).catch(() => {})
  }, [connectedTerminals, unsavedDrafts])

  const historyRef = useRef(history)
  // ref 只给事件回调读：跟着 state 走，避免渲染期写 ref。
  useEffect(() => {
    historyRef.current = history
  }, [history])
  /** 两条分隔条的 window 监听：拖出分隔条、指针捕获丢失后仍能收到移动与抬起。 */
  const splitterDragListenersRef = useRef<PointerDragListeners | null>(null)
  const railDragListenersRef = useRef<PointerDragListeners | null>(null)

  const panelWidthMax = filePanelMaxWidth(workspaceWidth)
  const effectivePanelWidth = clampFilePanelWidth(panelWidth, workspaceWidth)
  const effectiveRailWidth = clampRailWidth(railWidth)
  /** 断线或失败时给出会话级说明；主机已从清单消失的标签只说明原因，不提供重连。 */
  const sessionEnded = active !== undefined && (active.status === 'closed' || active.status === 'failed')
  const reconnectable = active !== undefined && sessionEnded && !active.missingHost

  /** 只由弹窗内的操作触发刷新：失败上抛，由弹窗就地显示原因（全屏遮罩会盖住全局错误条）。 */
  const refreshHosts = useCallback(async (): Promise<void> => {
    setHosts(await api.listHosts())
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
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
          setFilesCollapsed(loaded.filesCollapsed)
          // 宽度与设置一起读回；拖动/双击改宽都先写本地状态，不再需要同步 effect 回灌。
          setPanelWidth(loaded.filePanelWidth)
          setRailWidth(loaded.railWidth)
        }
      } catch {
        // 设置读不到就用出厂值。
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // 挂在 documentElement 上：弹框 portal 到 body，也共享同一套尺寸变量。
  useEffect(() => {
    document.documentElement.dataset.uiSize = settings.uiSize
  }, [settings.uiSize])

  // 根元素是应用主题的唯一入口：普通界面与 body 下的 portal 共用同一套语义令牌。
  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme
  }, [settings.theme])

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

  useEffect(() => api.onHostKeyPrompt(setHostKey), [])

  /**
   * 状态栏指标目标跟随活动页签：已连接的 SSH 传 hostId + sessionId；
   * SSH 连接中/断开/失败传 hostId + sessionId:null（显示 —，不回落本机）；本地/无会话传 local。
   * 写入失败静默——指标取不到只显示 —，不打断会话操作。
   */
  const activeKind = active?.kind
  const activeStatus = active?.status
  const activeSessionId = active?.sessionId
  const activeHostId = active?.host.id
  useEffect(() => {
    const target: MetricsTarget =
      activeKind === 'ssh' && activeHostId
        ? {
            kind: 'ssh',
            hostId: activeHostId,
            sessionId: activeStatus === 'connected' && activeSessionId ? activeSessionId : null,
          }
        : { kind: 'local' }
    void api.metrics.setTarget(target).catch(() => {})
  }, [activeKind, activeStatus, activeSessionId, activeHostId])

  /** 状态栏的期望来源、归属提示文字与是否可显示数值（SSH 未连接时一律 —）。 */
  const metricSource: MetricSource =
    activeKind === 'ssh' && activeHostId ? { kind: 'ssh', hostId: activeHostId } : { kind: 'local' }
  const metricHostLabel = activeKind === 'ssh' ? active?.host.host : undefined
  const metricLive = activeKind !== 'ssh' || activeStatus === 'connected'
  /** 来源一变就重挂状态栏，丢掉旧来源留下的读数状态（同主机多页签 key 不变，读数连续）。 */
  const metricSourceKey = metricSource.kind === 'ssh' ? `ssh:${metricSource.hostId}` : 'local'

  /**
   * 本地会话的面板根：优先用会话启动目录（OSC 7 缺位时的降级来源），拿不到再问家目录。
   * 只在本地标签活动时解析，切走就丢弃结果——避免上一个会话的根盖住新会话的面板。
   */
  useEffect(() => {
    if (active?.kind !== 'local') return
    let cancelled = false
    void resolveLocalRoot(active.initialCwd)
      .then((root) => {
        if (!cancelled) setLocalRoot(root)
      })
      .catch(() => {
        // 拿不到根只是本地面板不显示，终端与其它功能不受影响。
        if (!cancelled) setLocalRoot(undefined)
      })
    return () => {
      cancelled = true
    }
  }, [active?.kind, active?.initialCwd])

  /**
   * 设置写入串行化：主进程 JsonStore 用同一个 `.tmp` 落盘，并发 update 会互相覆盖，
   * 后发起的字段（如本地 shell 路径）可能被先发起的那笔吞掉。
   */
  const settingsWriteRef = useRef<Promise<void>>(Promise.resolve())
  const updateSettings = useCallback((patch: SettingsPatch): void => {
    settingsWriteRef.current = settingsWriteRef.current
      .then(() => writeSettings(patch))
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

  /** 新建会话的有效分组：显式输入优先，留空按会话类型固定归 Local / SSH，不沿用旧分组。 */
  const createGroup = useCallback(
    (kind: 'local' | 'ssh', raw: string): string => raw.trim() || defaultGroup(kind),
    [],
  )

  /** 分组折叠按名字独立记录；同样先落本地状态，再整张表写盘。 */
  const toggleGroup = useCallback(
    (name: string): void => {
      const collapsedGroups = { ...settings.collapsedGroups, [name]: !settings.collapsedGroups[name] }
      setSettings({ ...settings, collapsedGroups })
      updateSettings({ collapsedGroups })
    },
    [settings, updateSettings],
  )

  const toggleSidebar = useCallback((): void => {
    updateSidebarCollapsed(!sidebarCollapsed)
  }, [sidebarCollapsed, updateSidebarCollapsed])

  /** 文件面板折叠与 rail 同款：先落本地状态再写盘，IPC 往返期间不等界面。 */
  const toggleFilesCollapsed = useCallback((): void => {
    const collapsed = !filesCollapsed
    setFilesCollapsed(collapsed)
    updateSettings({ filesCollapsed: collapsed })
  }, [filesCollapsed, updateSettings])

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

  /** 会话栏宽度同样只落盘一次；上下限固定，不随窗口变化。 */
  const commitRailWidth = useCallback(
    (next: number): void => {
      const clamped = clampRailWidth(next)
      setRailWidth(clamped)
      if (clamped !== settings.railWidth) updateSettings({ railWidth: clamped })
    },
    [settings.railWidth, updateSettings],
  )

  // App 常驻不会卸载，这里只是兜底：卸载/热更新后不留 window 监听。
  useEffect(
    () => () => {
      detachPointerDrag(splitterDragListenersRef)
      detachPointerDrag(railDragListenersRef)
    },
    [],
  )

  const startSplitterDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    startPointerDrag(
      event,
      {
        direction: -1,
        startWidth: effectivePanelWidth,
        clamp: (width) => clampFilePanelWidth(width, workspaceWidth),
        preview: setPanelWidth,
        commit: commitPanelWidth,
      },
      splitterDragListenersRef,
    )
  }

  const onSplitterKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    commitPanelWidth(effectivePanelWidth + (event.key === 'ArrowLeft' ? RESIZE_STEP : -RESIZE_STEP))
  }

  const startRailDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    startPointerDrag(
      event,
      {
        direction: 1,
        startWidth: effectiveRailWidth,
        clamp: clampRailWidth,
        preview: setRailWidth,
        commit: commitRailWidth,
      },
      railDragListenersRef,
    )
  }

  const onRailResizeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    commitRailWidth(effectiveRailWidth + (event.key === 'ArrowLeft' ? -RESIZE_STEP : RESIZE_STEP))
  }

  const resetRailWidth = (): void => {
    commitRailWidth(RAIL_DEFAULT_WIDTH)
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

  /**
   * git 查询路径：远端用 OSC 7 上报的 cwd，本地用面板根（本地 shell 不上报 OSC 7）。
   * 拿不到路径就不查，上下文栏因此不会出现分支节点。
   */
  const gitPath = active?.kind === 'local' ? localRoot : active?.cwd?.trim() || undefined
  const git = useGitStatus({
    source: active?.kind === 'local' ? 'local' : 'remote',
    root: gitPath,
    sessionId: active?.kind === 'ssh' ? active.sessionId : undefined,
    enabled: Boolean(active && gitPath),
  })

  const hostIds = hostIdsOf(tabs)
  const localActive = active?.kind === 'local' ? active : undefined
  /** 本地标签退出活动态后仍保留面板实例，删除进行中的锁与浏览状态不能随切标签丢失。 */
  const keepLocalPane =
    localActive !== undefined || localRoot !== undefined || tabs.tabs.some((tab) => tab.kind === 'local')
  /** 有活动会话就有面板：SSH 主机按主机常挂载，本地标签一个实例（设计 D3）。 */
  const hasFilePanel = hostIds.length > 0 || keepLocalPane
  /** 面板跟随活动会话显示：SSH 看当前主机，本地看本机目录；没有活动会话时整块不渲染。 */
  const showFilePanel = active !== undefined
  /** 折叠时列宽收成 40px 窄条；面板实例不卸载，展开后浏览状态不丢。 */  const filePanelColumns = !showFilePanel
    ? 'minmax(0, 1fr)'
    : filesCollapsed
      ? 'minmax(0, 1fr) 40px'
      : `minmax(0, 1fr) auto ${effectivePanelWidth}px`
  /** 文件面板列宽：外壳只负责挂样式，宽度计算仍留在 App。 */
  const workspaceStyle = hasFilePanel ? { gridTemplateColumns: filePanelColumns } : undefined
  const safetyState = updates.state.phase === 'safety' ? updates.state : null

  return (
    <>
      <AppShell
        contextbar={<ContextBar tab={active} branch={git.branch} />}
        rail={
          <Rail
            tabs={tabs.tabs}
            activeId={tabs.activeId}
            collapsed={sidebarCollapsed}
            collapsedGroups={settings.collapsedGroups}
            width={effectiveRailWidth}
            onActivate={(id) => setTabs((current) => activateTab(current, id))}
            onClose={closeTab}
            onRename={(id, title) => setTabs((current) => renameTab(current, id, title))}
            onSetGroup={setGroup}
            onToggleGroup={toggleGroup}
            onNew={() => setDialogOpen(true)}
            onToggleCollapsed={toggleSidebar}
            onSettings={() => setSettingsOpen(true)}
            onHosts={() => setDialogOpen(true)}
            onResizeStart={startRailDrag}
            onResizeKeyDown={onRailResizeKeyDown}
            onResizeReset={resetRailWidth}
          />
        }
        banner={
          <>
            {error && (
              <div className="banner banner--error" role="alert">
                {error}
                <button type="button" onClick={() => setError(null)}>
                  关闭
                </button>
              </div>
            )}
            {sessionEnded && active && (
              <div className="banner banner--session" role="status" data-testid="session-notice">
                <span className="banner__text">
                  {STATE_TEXT[active.status]}
                  {active.detail ? ` · ${active.detail}` : ''}
                </span>
                {reconnectable && (
                  <button type="button" onClick={() => reconnect(active.id)}>
                    {active.kind === 'local' ? '重开' : '重连'}
                  </button>
                )}
              </div>
            )}
          </>
        }
        statusbar={
          <StatusBar
            key={metricSourceKey}
            source={metricSource}
            hostLabel={metricHostLabel}
            live={metricLive}
          />
        }
        workspaceRef={workspaceRef}
        workspaceStyle={workspaceStyle}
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
                        kind={tab.kind}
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
              {hydrated && tabs.tabs.length === 0 && (
                <div className="terminal-hint">
                  点击左侧「新建会话」选择主机，或从「主机」对话框开一个本地终端。
                </div>
              )}
            </section>
            {hasFilePanel && (
              <>
                {showFilePanel && !filesCollapsed && (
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
                {/* 折叠只换形态：面板实例仍挂载（display:none），展开后展开链与暂停跟随都在。 */}
                {showFilePanel && filesCollapsed && <FilesStrip onExpand={toggleFilesCollapsed} />}
                {/* 常挂载只隐藏：切回 SSH 标签时展开链与暂停跟随不丢；display:none 同时移出可访问性树。 */}
                <aside
                  className="file-pane"
                  aria-label={active?.kind === 'local' ? '本地文件' : '远程文件'}
                  style={showFilePanel && !filesCollapsed ? undefined : { display: 'none' }}
                >
                  {hostIds.map((hostId) => {
                    const hostTabs = tabs.tabs.filter((tab) => tab.host.id === hostId)
                    const activeForHost = active?.host.id === hostId ? active : undefined
                    // 同一主机共享连接，活动标签正在重连时先用同主机其它标签的会话撑住面板。
                    const sessionId = activeForHost?.sessionId ?? hostTabs.find((tab) => tab.sessionId)?.sessionId
                    const visible = Boolean(activeForHost)
                    // 面板实例按主机常挂载；数据源由它自己的活动标签决定，不用全局 active。
                    const input = paneInputFor(activeForHost, sessionId)
                    return (
                      <div
                        key={hostId}
                        className="file-pane__host"
                        data-testid="files-pane"
                        data-host-id={hostId}
                        aria-hidden={!visible}
                        style={{ display: visible ? 'block' : 'none' }}
                      >
                        <FilesPane
                          input={input}
                          sessionId={sessionId}
                          connectionState={activeForHost?.status ?? 'connecting'}
                          uiSize={settings.uiSize}
                          followEnabled={settings.followEnabled}
                          gitChanges={activeForHost ? git.changes : null}
                          onRefreshGit={activeForHost ? git.refresh : undefined}
                          onCollapse={toggleFilesCollapsed}
                          onPathsVisited={(visits) => pathHistoryRef.current.record(hostId, visits)}
                          onDraftChange={(dirty) => reportDraft(`ssh:${hostId}`, dirty)}
                        />
                      </div>
                    )
                  })}
                  {keepLocalPane && (
                    // 本地标签一个实例就够：重开 shell 时 sessionId 变化会换代数据源，旧结果自然丢弃。
                    <div
                      className="file-pane__host"
                      data-testid="files-pane"
                      data-host-id={LOCAL_HOST_ID}
                      aria-hidden={localActive === undefined}
                      style={{ display: localActive ? 'block' : 'none' }}
                    >
                      <FilesPane
                        input={
                          localActive
                            ? paneInputFor(localActive, localActive.sessionId, localRoot)
                            : { kind: 'hidden', reason: 'no-session' }
                        }
                        sessionId={localActive?.sessionId}
                        connectionState={localActive?.status ?? 'closed'}
                        uiSize={settings.uiSize}
                        followEnabled={settings.followEnabled}
                        gitChanges={localActive ? git.changes : null}
                        onRefreshGit={localActive ? git.refresh : undefined}
                        onCollapse={toggleFilesCollapsed}
                        onPathsVisited={(visits) => pathHistoryRef.current.record(LOCAL_HOST_ID, visits)}
                        onDraftChange={(dirty) => reportDraft(LOCAL_HOST_ID, dirty)}
                      />
                    </div>
                  )}
                </aside>
              </>
            )}
      </AppShell>

      {dialogOpen && (
        <HostsDialog
          hosts={hosts}
          onAdd={addHost}
          onRemove={removeHost}
          onRename={renameHost}
          onConnect={(host, group) => {
            setDialogOpen(false)
            openTab(host, createGroup('ssh', group))
          }}
          onLocal={(group) => {
            setDialogOpen(false)
            openLocalTab(createGroup('local', group))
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
          updateState={updates.state}
          onCheckUpdate={updates.check}
          onConfirmUpdate={updates.confirm}
          onCancelCountdown={updates.cancelCountdown}
          onInstallReady={updates.installReady}
          onRetryUpdate={updates.retry}
        />
      )}

      {safetyState && (
        <SafetyDialog
          state={safetyState}
          connectedTerminals={connectedTerminals}
          unsavedDrafts={unsavedDrafts}
          onLater={() => updates.later(safetyState.version)}
          onConfirm={updates.confirmSafety}
        />
      )}

      <UpdateToast
        state={updates.state}
        autoUpdate={settings.autoUpdate}
        dismissedVersion={updates.dismissedVersion}
        onLater={updates.dismiss}
        onConfirm={updates.confirm}
        onCancelCountdown={updates.cancelCountdown}
        onInstallReady={updates.installReady}
        onRetry={updates.retry}
      />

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
    </>
  )
}
