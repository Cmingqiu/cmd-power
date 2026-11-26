import { useCallback, useEffect, useRef, useState } from 'react'
import {
  TERMINAL_PORT_CHANNEL,
  type AddHostInput,
  type HostKeyPromptPayload,
  type HostSummary,
  type TerminalPortHandoff,
} from '../../shared/ipc'
import { ApiError, api } from './api'
import { HostKeyDialog, HostsDialog, PasswordDialog } from './dialogs'
import FilePanel from './FilePanel'
import TerminalView, { type TerminalHandle } from './terminal/TerminalView'

type Status = 'idle' | 'connecting' | 'connected' | 'closed' | 'failed'

type AppInfoView = { version: string; platform: string; electron: string }

const STATUS_TEXT: Record<Status, string> = {
  idle: '未连接',
  connecting: '连接中…',
  connected: '已连接',
  closed: '已断开',
  failed: '连接失败',
}

function describe(error: unknown): string {
  if (error instanceof ApiError) return `${error.code} · ${error.message}`
  return error instanceof Error ? error.message : String(error)
}

export default function App() {
  const [info, setInfo] = useState<AppInfoView | null>(null)
  const [hosts, setHosts] = useState<HostSummary[]>([])
  const [dialogOpen, setDialogOpen] = useState(false)
  const [status, setStatus] = useState<Status>('idle')
  const [statusDetail, setStatusDetail] = useState<string | undefined>(undefined)
  const [sessionId, setSessionId] = useState<string | undefined>(undefined)
  const [hostKey, setHostKey] = useState<HostKeyPromptPayload | null>(null)
  const [credentialHost, setCredentialHost] = useState<HostSummary | null>(null)
  const [lastHost, setLastHost] = useState<HostSummary | null>(null)
  const [cwd, setCwd] = useState<string | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [portsVersion, setPortsVersion] = useState(0)

  const terminalRef = useRef<TerminalHandle>(null)
  const portsRef = useRef(new Map<string, MessagePort>())

  const refreshHosts = useCallback(async (): Promise<void> => {
    try {
      setHosts(await api.listHosts())
    } catch (caught) {
      setError(describe(caught))
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      // setState 都在 await 之后，避免在 effect 体内同步触发级联渲染。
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
        if (!cancelled) setError(describe(caught))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // 端口由 preload 用 window.postMessage 转交，这里校验来源并缓存。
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

  // 跟随只认当前会话上报的目录；setState 在事件回调里执行。
  useEffect(() => {
    if (!sessionId) return
    return api.onSessionCwd((event) => {
      if (event.sessionId === sessionId) setCwd(event.path)
    })
  }, [sessionId])

  // 会话建立后把端口接到终端上；端口可能先于会话结果到达，所以两者都作为依赖。
  useEffect(() => {
    if (!sessionId) return
    const port = portsRef.current.get(sessionId)
    if (!port) return
    portsRef.current.delete(sessionId)
    terminalRef.current?.attach(port)
  }, [sessionId, portsVersion])

  const connect = useCallback(async (host: HostSummary, password?: string): Promise<void> => {
    const size = terminalRef.current?.getSize() ?? { cols: 100, rows: 30 }
    setError(null)
    setLastHost(host)
    setCwd(undefined)
    setStatus('connecting')
    setStatusDetail(host.name)
    try {
      const result = await api.openSession({ hostId: host.id, cols: size.cols, rows: size.rows, password })
      setSessionId(result.sessionId)
      setStatus('connected')
      setDialogOpen(false)
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'E_AUTH_REQUIRED') {
        setStatus('idle')
        setCredentialHost(host)
        return
      }
      setStatus('failed')
      setStatusDetail(describe(caught))
    }
  }, [])

  const addHost = useCallback(
    async (input: AddHostInput): Promise<void> => {
      try {
        await api.addHost(input)
        await refreshHosts()
      } catch (caught) {
        setError(describe(caught))
      }
    },
    [refreshHosts],
  )

  const removeHost = useCallback(
    async (hostId: string): Promise<void> => {
      try {
        await api.removeHost(hostId)
        await refreshHosts()
      } catch (caught) {
        setError(describe(caught))
      }
    },
    [refreshHosts],
  )

  const renameHost = useCallback(
    async (hostId: string, name: string): Promise<void> => {
      try {
        await api.setHostAlias(hostId, name)
        await refreshHosts()
      } catch (caught) {
        setError(describe(caught))
      }
    },
    [refreshHosts],
  )

  const answerHostKey = (accepted: boolean): void => {
    const prompt = hostKey
    setHostKey(null)
    if (!prompt) return
    void api.answerHostKey({ requestId: prompt.requestId, accepted }).catch(() => {})
  }

  return (
    <div className="app">
      <header className="titlebar">
        <span className="brand">cmdpower</span>
        <span className={`status status--${status}`} data-status={status}>
          {STATUS_TEXT[status]}
          {statusDetail ? ` · ${statusDetail}` : ''}
        </span>
        {(status === 'closed' || status === 'failed') && lastHost && (
          <button type="button" className="titlebar__button" onClick={() => void connect(lastHost)}>
            重连
          </button>
        )}
        <span className="titlebar__spacer" />
        {info && (
          <span className="meta">
            v{info.version} · {info.platform} · Electron {info.electron}
          </span>
        )}
        <button type="button" className="titlebar__button" onClick={() => setDialogOpen(true)}>
          主机
        </button>
      </header>

      {error && (
        <div className="banner banner--error" role="alert">
          {error}
          <button type="button" onClick={() => setError(null)}>
            关闭
          </button>
        </div>
      )}

      <main className="workspace">
        <section className="terminal-pane" aria-label="终端">
          <TerminalView
            ref={terminalRef}
            onResize={() => {}}
            onRemoteClose={() => {
              terminalRef.current?.detach()
              setStatus('closed')
            }}
          />
          {status === 'idle' && (
            <div className="terminal-hint">点击右上角「主机」添加并连接一台服务器</div>
          )}
        </section>
        <aside className="file-pane" aria-label="远程文件">
          {/* 换会话时用 key 强制重挂载，目录树状态自然重置，不必在 effect 里 setState。 */}
          <FilePanel
            key={sessionId ?? 'no-session'}
            sessionId={status === 'connected' ? sessionId : undefined}
            cwd={cwd}
          />
        </aside>
      </main>

      {dialogOpen && (
        <HostsDialog
          hosts={hosts}
          onAdd={addHost}
          onRemove={removeHost}
          onRename={renameHost}
          onConnect={(host) => void connect(host)}
          onClose={() => setDialogOpen(false)}
        />
      )}

      {hostKey && <HostKeyDialog prompt={hostKey} onAnswer={answerHostKey} />}

      {credentialHost && (
        <PasswordDialog
          hostName={credentialHost.name}
          onCancel={() => setCredentialHost(null)}
          onSubmit={(password) => {
            const host = credentialHost
            setCredentialHost(null)
            void connect(host, password)
          }}
        />
      )}
    </div>
  )
}
