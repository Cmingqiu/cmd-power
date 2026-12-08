import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RemoteEntryDto } from '../../shared/ipc'
import { api, transferApi } from './api'
import { ConfirmDialog, ConflictDialog, PromptDialog } from './dialogs'
import { cwdChain } from './follow'
import type { PathVisit } from './path-history'
import type { TabStatus } from './tabs'
import { computeWindow } from './virtual-window'

type DirState =
  | { status: 'loading' }
  | { status: 'ready'; entries: RemoteEntryDto[] }
  | { status: 'error'; message: string }

type Row = {
  entry: RemoteEntryDto
  depth: number
}

type PromptState =
  | { mode: 'mkdir'; parent: string; value: string }
  | { mode: 'rename'; entry: RemoteEntryDto; value: string }

type PendingUpload =
  | { kind: 'paths'; remoteDir: string; localPaths: string[]; names: string[] }
  | { kind: 'bytes'; remoteDir: string; files: { name: string; data: ArrayBuffer }[]; names: string[] }

type TransferState = { id: string; text: string }

const ROW_HEIGHT = 24
const OVERSCAN = 6

export default function FilePanel(props: {
  sessionId?: string
  cwd?: string
  connectionState: TabStatus
  followEnabled?: boolean
  onPathsVisited?: (visits: PathVisit[]) => void
}) {
  const { sessionId } = props
  const followEnabled = props.followEnabled ?? true
  const [dirs, setDirs] = useState<Record<string, DirState>>({ '/': { status: 'loading' } })
  const [expanded, setExpanded] = useState<Set<string>>(new Set(['/']))
  const [showHidden, setShowHidden] = useState(false)
  const [selected, setSelected] = useState<RemoteEntryDto | undefined>(undefined)
  const [prompt, setPrompt] = useState<PromptState | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<RemoteEntryDto | null>(null)
  const [conflict, setConflict] = useState<PendingUpload | null>(null)
  const [transfer, setTransfer] = useState<TransferState | null>(null)
  const [pausedFollow, setPausedFollow] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(360)
  const listRef = useRef<HTMLDivElement>(null)
  /** 当前会话；异步读取回来时用它判断结果是否已过期（断线/换会话）。 */
  const sessionRef = useRef(sessionId)
  const expandedRef = useRef(expanded)
  /** 浏览过的目录/文件是路径候选的来源，回调放 ref 里避免 effect 依赖抖动。 */
  const visitedRef = useRef(props.onPathsVisited)
  // 同步放进 effect：渲染期间写 ref 会被 react-hooks/refs 判为不纯。
  useEffect(() => {
    sessionRef.current = sessionId
  }, [sessionId])
  useEffect(() => {
    expandedRef.current = expanded
  }, [expanded])
  useEffect(() => {
    visitedRef.current = props.onPathsVisited
  }, [props.onPathsVisited])

  const recordVisits = useCallback((path: string, entries: readonly RemoteEntryDto[]): void => {
    const visits: PathVisit[] = [
      { path, isDir: true },
      ...entries.map((entry) => ({ path: entry.path, isDir: entry.type === 'dir' })),
    ]
    visitedRef.current?.(visits)
  }, [])

  const load = useCallback(
    async (path: string): Promise<void> => {
      const session = sessionRef.current
      if (!session) return
      setDirs((current) => ({ ...current, [path]: { status: 'loading' } }))
      try {
        const entries = await api.listDir(session, path)
        if (sessionRef.current !== session) return
        setDirs((current) => ({ ...current, [path]: { status: 'ready', entries } }))
        recordVisits(path, entries)
      } catch (caught) {
        if (sessionRef.current !== session) return
        const message = caught instanceof Error ? caught.message : String(caught)
        setDirs((current) => ({ ...current, [path]: { status: 'error', message } }))
      }
    },
    [recordVisits],
  )

  /**
   * 整树重读：串行读给定目录集合，成功就地替换该节点、失败只把该节点置错误态。
   * 连接/重连后恢复已展开链与工具栏「刷新」共用这一入口，避免两套实现漂移。
   * `read` 记录真正读成功的目录，供刷新校准选中项时判断「可不可以断定它不存在」。
   * 会话已切换时返回 undefined。
   */
  const reloadTree = useCallback(
    async (
      targets: readonly string[],
    ): Promise<{ present: Set<string>; read: Set<string> } | undefined> => {
      const session = sessionRef.current
      if (!session) return undefined
      const present = new Set<string>()
      const read = new Set<string>()
      for (const path of targets) {
        try {
          const entries = await api.listDir(session, path)
          if (sessionRef.current !== session) return undefined
          setDirs((current) => ({ ...current, [path]: { status: 'ready', entries } }))
          recordVisits(path, entries)
          read.add(path)
          for (const entry of entries) present.add(entry.path)
        } catch (caught) {
          if (sessionRef.current !== session) return undefined
          const message = caught instanceof Error ? caught.message : String(caught)
          setDirs((current) => ({ ...current, [path]: { status: 'error', message } }))
        }
      }
      return { present, read }
    },
    [recordVisits],
  )

  /** 根目录 + 所有已展开目录，去重后就是「整树重读」的读取集合。 */
  const treePaths = useCallback((): string[] => {
    return ['/', ...expandedRef.current].filter((path, index, all) => all.indexOf(path) === index)
  }, [])

  // 首次连接与断线重连都会换 sessionId：重读根目录与已展开链，恢复断开前正在看的路径。
  useEffect(() => {
    if (!sessionId) return
    void reloadTree(treePaths())
  }, [sessionId, reloadTree, treePaths])

  // 传输进度由主进程推送；按会话过滤，多主机的面板才不会互相串进度。
  useEffect(() => {
    return transferApi.onProgress((progress) => {
      if (!sessionId || progress.sessionId !== sessionId) return
      const percent = progress.total > 0 ? Math.round((progress.transferred / progress.total) * 100) : 0
      setTransfer({
        id: progress.transferId,
        text: `${progress.direction === 'upload' ? '上传' : '下载'} ${progress.name} ${percent}%`,
      })
      if (progress.total > 0 && progress.transferred >= progress.total) {
        setTimeout(() => setTransfer(null), 600)
      }
    })
  }, [sessionId])
  useEffect(() => {
    const element = listRef.current
    if (!element) return
    const observer = new ResizeObserver(() => setViewportHeight(element.clientHeight))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const followTo = useCallback(
    (path: string): void => {
      const chain = cwdChain(path)
      if (chain.length === 0) return
      setExpanded((current) => new Set([...current, ...chain]))
      for (const link of chain) if (!dirs[link]) void load(link)
    },
    [dirs, load],
  )

  // 跟随远端 cwd：放到定时器里执行，避免 effect 体内同步 setState。
  useEffect(() => {
    const cwd = props.cwd
    if (!followEnabled || !cwd || pausedFollow) return
    const timer = setTimeout(() => followTo(cwd), 0)
    return () => clearTimeout(timer)
  }, [props.cwd, followEnabled, pausedFollow, followTo])

  const toggle = (path: string): void => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(path)) {
        next.delete(path)
        return next
      }
      next.add(path)
      if (!dirs[path]) void load(path)
      return next
    })
  }

  const rows = useMemo<Row[]>(() => {
    const result: Row[] = []
    const walk = (path: string, depth: number): void => {
      const state = dirs[path]
      if (!state || state.status !== 'ready') return
      for (const entry of state.entries) {
        if (!showHidden && entry.isHidden) continue
        result.push({ entry, depth })
        if (entry.type === 'dir' && expanded.has(entry.path)) walk(entry.path, depth + 1)
      }
    }
    walk('/', 0)
    return result
  }, [dirs, expanded, showHidden])

  const { first, last } = computeWindow({
    rowCount: rows.length,
    scrollTop,
    viewportHeight,
    rowHeight: ROW_HEIGHT,
    overscan: OVERSCAN,
  })
  const visibleRows = rows.slice(first, last)

  const reloadParent = async (path: string): Promise<void> => {
    await load(parentOf(path))
  }

  /** 刷新 = 整树重读：保留展开态与选中、不清空已有列表；选中项已不存在时清空选中。 */
  const refreshTree = async (): Promise<void> => {
    const result = await reloadTree(treePaths())
    if (!result) return
    setSelected((current) => {
      if (!current) return current
      // 只有选中项所在目录这次读成功了，才能断定它「已不存在」；父目录读失败时不动选中。
      if (!result.read.has(parentOf(current.path)) || result.present.has(current.path)) return current
      return undefined
    })
  }

  const startUpload = async (): Promise<void> => {
    const { paths } = await transferApi.pickUploadFiles()
    if (paths.length === 0) return
    await beginUpload({ kind: 'paths', remoteDir: targetParent(), localPaths: paths, names: paths.map(baseNameOf) })
  }

  /** 选文件与拖拽共用同一套冲突检测与上传流程。 */
  const beginUpload = async (pending: PendingUpload): Promise<void> => {
    const { conflicts } = await transferApi.checkConflicts(sessionId ?? '', pending.remoteDir, pending.names)
    if (conflicts.length > 0) {
      setConflict({ ...pending, names: conflicts })
      return
    }
    await executeUpload(pending, 'overwrite')
  }

  const executeUpload = async (pending: PendingUpload, conflictChoice: 'overwrite' | 'skip' | 'rename'): Promise<void> => {
    await runAction(async () => {
      if (pending.kind === 'paths') {
        await transferApi.upload(sessionId ?? '', pending.remoteDir, pending.localPaths, conflictChoice)
      } else {
        for (const file of pending.files) {
          await transferApi.uploadBytes({
            sessionId: sessionId ?? '',
            remoteDir: pending.remoteDir,
            name: file.name,
            data: file.data,
            conflict: conflictChoice,
          })
        }
      }
      await load(pending.remoteDir)
    })
  }

  // 拖拽上传：目标目录取当前选中目录，否则根目录。
  const handleDrop = async (event: React.DragEvent<HTMLDivElement>): Promise<void> => {
    event.preventDefault()
    if (!sessionId) return
    const dropped = Array.from(event.dataTransfer.files)
    if (dropped.length === 0) return
    const files = await Promise.all(
      dropped.map(async (file) => ({ name: file.name, data: await file.arrayBuffer() })),
    )
    await beginUpload({
      kind: 'bytes',
      remoteDir: targetParent(),
      files,
      names: files.map((file) => file.name),
    })
  }

  const startDownload = async (): Promise<void> => {
    if (!selected || selected.type === 'dir') return
    const { path } = await transferApi.pickDownloadDir()
    if (!path) return
    await runAction(async () => {
      await transferApi.download(sessionId ?? '', selected.path, path)
    })
  }

  const runAction = async (action: () => Promise<void>): Promise<void> => {
    setActionError(null)
    try {
      await action()
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : String(caught))
    }
  }

  const targetParent = (): string => {
    if (!selected) return '/'
    return selected.type === 'dir' ? selected.path : parentOf(selected.path)
  }

  const rootState = dirs['/']

  return (
    <div className="file-panel">
      <div className="file-panel__bar">
        <span className="file-panel__title">远端文件</span>
        <label className="file-panel__toggle">
          <input type="checkbox" checked={showHidden} onChange={(event) => setShowHidden(event.target.checked)} />
          隐藏文件
        </label>
      </div>

      <div className="file-panel__bar file-panel__follow">
        <span className="file-panel__follow-text">
          {!followEnabled
            ? '跟随已在设置中关闭'
            : pausedFollow
              ? '已暂停跟随'
              : props.cwd
                ? `跟随 ${props.cwd}`
                : sessionId
                  ? '跟随不可用（远端未上报目录）'
                  : ''}
        </span>
        {pausedFollow && followEnabled && (
          <button type="button" onClick={() => setPausedFollow(false)}>
            恢复跟随
          </button>
        )}
      </div>

      <div className="file-panel__bar file-panel__actions">
        <button
          type="button"
          disabled={!sessionId}
          onClick={() => setPrompt({ mode: 'mkdir', parent: targetParent(), value: '' })}
        >
          新建目录
        </button>
        <button
          type="button"
          disabled={!selected || selected.path === '/'}
          onClick={() => {
            if (selected) setPrompt({ mode: 'rename', entry: selected, value: selected.name })
          }}
        >
          重命名
        </button>
        <button
          type="button"
          disabled={!selected || selected.path === '/'}
          onClick={() => {
            if (selected) setConfirmRemove(selected)
          }}
        >
          删除
        </button>
        <button
          type="button"
          disabled={!sessionId}
          onClick={() => void startUpload()}
        >
          上传
        </button>
        <button
          type="button"
          disabled={!selected || selected.type === 'dir'}
          onClick={() => void startDownload()}
        >
          下载
        </button>
        <button
          type="button"
          disabled={!sessionId}
          onClick={() => void refreshTree()}
        >
          刷新
        </button>
      </div>

      {transfer && (
        <div className="file-panel__transfer">
          {transfer.text}
          <button
            type="button"
            onClick={() => {
              void transferApi.cancelTransfer(transfer.id)
            }}
          >
            取消
          </button>
        </div>
      )}
      {actionError && <div className="file-panel__error">{actionError}</div>}
      {!sessionId && props.connectionState === 'connecting' && (
        <div className="file-panel__empty">正在连接主机…</div>
      )}
      {!sessionId && (props.connectionState === 'closed' || props.connectionState === 'failed') && (
        <div className="file-panel__error">连接已断开：未完成的读取与传输已取消，重连后自动恢复</div>
      )}
      {sessionId && rootState?.status === 'error' && (
        <div className="file-panel__error">无法读取根目录：{rootState.message}</div>
      )}
      {sessionId && rootState?.status === 'ready' && rows.length === 0 && (
        <div className="file-panel__empty">目录为空</div>
      )}

      <div
        className="file-tree"
        role="tree"
        ref={listRef}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => void handleDrop(event)}
      >
        <div style={{ height: rows.length * ROW_HEIGHT, position: 'relative' }}>
          {visibleRows.map(({ entry, depth }, index) => {
            const rowIndex = first + index
            const dirState = dirs[entry.path]
            const isSelected = selected?.path === entry.path
            return (
              <div
                key={entry.path}
                role="treeitem"
                aria-expanded={entry.type === 'dir' ? expanded.has(entry.path) : undefined}
                aria-selected={isSelected}
                style={{ position: 'absolute', top: rowIndex * ROW_HEIGHT, left: 0, right: 0, height: ROW_HEIGHT }}
              >
                <button
                  type="button"
                  className={`file-row file-row--${entry.type}${isSelected ? ' file-row--selected' : ''}${
                    props.cwd === entry.path ? ' file-row--cwd' : ''
                  }`}
                  style={{ paddingLeft: 8 + depth * 14 }}
                  title={entry.path}
                  onClick={() => {
                    setSelected(entry)
                    // 手动浏览目录即视为接管面板，暂停自动跟随。
                    if (entry.type === 'dir') {
                      setPausedFollow(true)
                      toggle(entry.path)
                    }
                  }}
                >
                  <span className="file-row__marker">
                    {entry.type === 'dir' ? (expanded.has(entry.path) ? '▾' : '▸') : entry.type === 'symlink' ? '↳' : ' '}
                  </span>
                  <span className="file-row__name">
                    {entry.name}
                    {entry.type === 'dir' ? '/' : ''}
                  </span>
                  {entry.type === 'file' && <span className="file-row__size">{formatSize(entry.size)}</span>}
                  {dirState?.status === 'loading' && <span className="file-row__note">…</span>}
                  {dirState?.status === 'error' && (
                    <span className="file-row__note file-row__note--error" title={dirState.message}>
                      无权限或不可读
                    </span>
                  )}
                </button>
              </div>
            )
          })}
        </div>
      </div>

      {prompt && (
        <PromptDialog
          title={prompt.mode === 'mkdir' ? '新建目录' : '重命名'}
          label={prompt.mode === 'mkdir' ? '目录名' : '新名称'}
          initialValue={prompt.value}
          confirmText={prompt.mode === 'mkdir' ? '创建' : '保存'}
          onCancel={() => setPrompt(null)}
          onSubmit={(value) => {
            const name = value.trim()
            if (!name) return
            const current = prompt
            setPrompt(null)
            void runAction(async () => {
              if (current.mode === 'mkdir') {
                await api.mkdir(sessionId ?? '', joinPath(current.parent, name))
                await load(current.parent)
              } else {
                const from = current.entry.path
                await api.rename(sessionId ?? '', from, joinPath(parentOf(from), name))
                await reloadParent(from)
              }
            })
          }}
        />
      )}

      {conflict && (
        <ConflictDialog
          names={conflict.names}
          onCancel={() => setConflict(null)}
          onChoose={(choice) => {
            const current = conflict
            setConflict(null)
            void executeUpload(current, choice)
          }}
        />
      )}

      {confirmRemove && (
        <ConfirmDialog
          title="删除远端文件"
          message={`将删除 ${confirmRemove.type === 'dir' ? '目录' : '文件'}：${confirmRemove.path}。此操作不可撤销。`}
          confirmText="删除"
          onCancel={() => setConfirmRemove(null)}
          onConfirm={() => {
            const target = confirmRemove
            setConfirmRemove(null)
            void runAction(async () => {
              await api.remove(sessionId ?? '', target.path, target.type === 'dir' ? 'dir' : 'file')
              setSelected(undefined)
              await load(parentOf(target.path))
            })
          }}
        />
      )}
    </div>
  )
}

function parentOf(path: string): string {
  const index = path.lastIndexOf('/')
  if (index <= 0) return '/'
  return path.slice(0, index)
}

function joinPath(parent: string, name: string): string {
  return parent === '/' ? `/${name}` : `${parent}/${name}`
}

function baseNameOf(path: string): string {
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return index >= 0 ? path.slice(index + 1) : path
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
