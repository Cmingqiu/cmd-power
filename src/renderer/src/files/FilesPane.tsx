import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ConflictChoice, FsConflict, FsUploadCandidate, UiSize } from '../../../shared/ipc'
import { describeFailure } from '../error-text'
import type { PathVisit } from '../path-history'
import { ConfirmDialog, ConflictDialog, PromptDialog } from '../dialogs'
import Menu, { type MenuItem } from '../shell/Menu'
import type { TabStatus } from '../tabs'
import { ApiError, transferApi } from '../api'
import { createSourceGuard } from './guard'
import FileDialog from './FileDialog'
import { useDerivedState } from './use-derived-state'
import { gitMarkOf, type PaneInput } from './pane-input'
import { cwdChain, isAtOrUnder, joinPath, parentOf } from './path'
import SearchResults from './SearchResults'
import { SEARCH_MAX_RESULTS } from './search'
import {
  applySelectGesture,
  EMPTY_SELECTION,
  normalizeDeleteTargets,
  pruneMissingSelected,
  renameSelected,
  selectionFromEntries,
  withoutSelected,
  type FileSelection,
} from './selection'
import type { GitMark, TreeEntry } from './source'
import TreeView, { type TreeRow } from './TreeView'

type DirState =
  | { status: 'loading' }
  | { status: 'ready'; entries: readonly TreeEntry[] }
  | { status: 'error'; message: string }

type PromptState =
  | { mode: 'mkdir'; parent: string; value: string }
  | { mode: 'newFile'; parent: string; value: string }
  | { mode: 'rename'; path: string; value: string }

/** 删除确认所携带的口径：单选沿用旧行为；选择集合多于 1 项时按归一后的目标批量删。 */
type RemoveRequest =
  | { kind: 'single'; target: TreeEntry }
  | { kind: 'batch'; targets: readonly TreeEntry[] }

type RemovingState = { current: TreeEntry; index?: number; total?: number }

type ConflictableUpload = (conflictChoice: 'overwrite' | 'skip' | 'rename') => Promise<void>

type ConflictState = {
  remoteDir: string
  /** 冲突弹窗只列出重名的几个。 */
  conflicts: FsConflict[]
  upload: ConflictableUpload
}

type TransferState = { id: string; text: string; settled?: boolean }

/**
 * 搜索视图：输入在头部下一行，结果替换树；`cancelled` / `truncated` 都表示「未搜完」。
 * 取消后仍带着已得结果（骨架在 signal 触发时返回部分结果），面板据此保留列表。
 */
type SearchView =
  | { status: 'running'; query: string; cancelling: boolean }
  | {
      status: 'done'
      query: string
      entries: readonly TreeEntry[]
      cancelled: boolean
      truncated: boolean
    }
  | { status: 'error'; query: string; message: string }

/** 一次进行中的搜索：取消只翻自己的标记并 abort，晚到的旧搜索靠引用比对丢弃。 */
type SearchRun = { controller: AbortController; cancelled: boolean }

/** 带结构化 path 的失败在错误码文案后追加定位；界面文案仍只由 code 决定。 */
function describePathFailure(caught: unknown): string {
  const base = describeFailure(caught)
  return caught instanceof ApiError && caught.path ? `${base}：${caught.path}` : base
}

type Props = {
  /** 由 paneInputFor 决定的活动会话：远端数据源或「挂载但隐藏」。 */
  input: PaneInput
  /** SSH 会话 id；传输进度与取消只按它过滤，本地源为 undefined。 */
  sessionId?: string
  connectionState: TabStatus
  uiSize: UiSize
  followEnabled?: boolean
  /** Task 14 注入 git 标记；缺省不显示任何标记。键已由主进程换算成相对面板根。 */
  gitChanges?: Record<string, GitMark> | null
  onPathsVisited?: (visits: PathVisit[]) => void
  /** 「刷新」同时重查 git 状态；由 App 传入 useGitStatus 的 refresh。 */
  onRefreshGit?: () => void
  /** 收起面板成窄条；入口在底部状态条，头部保持恰好五操作。 */
  onCollapse?: () => void
  /** 本面板当前打开的文件弹框是否有未保存草稿；同一面板最多一个编辑弹框。 */
  onDraftChange?: (dirty: boolean) => void
}

/**
 * 文件面板：头部五操作 + 跟随提示 + 目录树 + 底部状态条。
 * 数据源由 activity 决定（远端/本地），树视图只接收展平后的行；
 * 跟随、传输进度与错误态的既有行为原样保留，入口从头部挪到右键菜单与状态条。
 */
export default function FilesPane(props: Props) {
  const { input } = props
  /**
   * 连接断开时没有可用的数据源：面板保留已加载的结构并提示「连接已断开」，
   * 而不是拿失效的会话 id 再发请求（那只会得到「参数不合法」这类噪声错误）。
   */
  const connected = props.connectionState === 'connecting' || props.connectionState === 'connected'
  const source = input.kind !== 'hidden' && connected ? input.source : undefined
  const root = source?.root ?? '/'
  const followCwd = input.kind === 'hidden' ? undefined : input.cwd
  /**
   * 数据源令牌：`kind + 会话 id + 根`。成员是原始值而不是对象引用 ——
   * 重连后 sessionId 必换，App 再渲染也不会重读整树；但旧的异步结果会因令牌不符被丢弃。
   */
  const sourceToken = source ? `${source.kind}\u0000${props.sessionId ?? ''}\u0000${root}` : ''
  const [dirs, setDirs] = useState<Record<string, DirState>>({})
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set([root]))
  const [showHidden, setShowHidden] = useState(false)
  const [selection, setSelection] = useState<FileSelection>(EMPTY_SELECTION)
  const [prompt, setPrompt] = useState<PromptState | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<RemoveRequest | null>(null)
  const [removing, setRemoving] = useState<RemovingState | null>(null)
  const [conflict, setConflict] = useState<ConflictState | null>(null)
  const [transfer, setTransfer] = useState<TransferState | null>(null)
  const [actionNotice, setActionNotice] = useState<string | null>(null)
  const [pausedFollow, setPausedFollow] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [openFile, setOpenFile] = useState<TreeEntry | null>(null)
  const [menu, setMenu] = useState<{ entry?: TreeEntry; x: number; y: number } | null>(null)
  const [uploadMenu, setUploadMenu] = useState<{ x: number; y: number } | null>(null)
  const removingRef = useRef(false)

  /**
   * 数据源令牌是唯一的「当前代」口径：换会话 / 重连后旧结果晚到时丢弃，避免串到新会话的树上。
   * 每次数据源换代（会话 id / 根变化）重建实例，令牌随实例初始化 ——
   * 不能靠 effect 后再读 ref：App 每帧都会重建数据源对象，而 effect 晚于异步读取发起，
   * 以 ref 为准会让同一帧里的读取拿错代令牌。
   */
  const [guard] = useState(createSourceGuard)
  const [token] = useDerivedState<symbol>(() => guard.enter(sourceToken), [sourceToken])
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchView, setSearchView] = useState<SearchView | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [searchToken, setSearchToken] = useState(token)
  const searchRunRef = useRef<SearchRun | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  /**
   * 换数据源（换会话 / 重连）时搜索必须回到初始态：上一代的输入与结果留在面板上会误导，
   * 而晚到的结果本来就会被令牌守卫丢弃。渲染期调整状态，避免 effect 里同步 setState。
   */
  if (searchToken !== token) {
    setSearchToken(token)
    setSearchOpen(false)
    setSearchQuery('')
    setSearchView(null)
  }
  const [selectionToken, setSelectionToken] = useState(token)
  /**
   * 数据源换代（换标签根目录 / 换会话 / 重连 / 切走再回来）时清空选择与锚点；
   * 旧源上的路径不能漂到新一代树上。与搜索一样在渲染期调整，避免多显示一帧旧选择。
   */
  if (selectionToken !== token) {
    setSelectionToken(token)
    setSelection(EMPTY_SELECTION)
  }
  const sourceRef = useRef(source)
  const rootRef = useRef(root)
  const dirsRef = useRef(dirs)
  /** 浏览过的目录/文件是路径候选的来源，回调放 ref 里避免 effect 依赖抖动。 */
  const visitedRef = useRef(props.onPathsVisited)
  // 同步放进 effect：渲染期间写 ref 会被 react-hooks/refs 判为不纯。
  useEffect(() => {
    sourceRef.current = source
    rootRef.current = root
  }, [source, root])
  useEffect(() => {
    dirsRef.current = dirs
  }, [dirs])
  useEffect(() => {
    visitedRef.current = props.onPathsVisited
  }, [props.onPathsVisited])
  // 卸载或数据源换代时中止还在跑的搜索，别让 SFTP 读继续占着旧会话。
  useEffect(() => () => searchRunRef.current?.controller.abort(), [token])
  // 搜索框一展开就聚焦：用户点完按钮可以直接输入，不用再点一次。
  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus()
  }, [searchOpen])

  const recordVisits = useCallback((path: string, entries: readonly TreeEntry[]): void => {
    const visits: PathVisit[] = [
      { path, isDir: true },
      ...entries.map((entry) => ({ path: entry.path, isDir: entry.type === 'dir' })),
    ]
    visitedRef.current?.(visits)
  }, [])

  const load = useCallback(
    async (path: string): Promise<void> => {
      const current = sourceRef.current
      if (!current) return
      if (!guard.isCurrent(token)) return
      setDirs((state) => ({ ...state, [path]: { status: 'loading' } }))
      try {
        const entries = await current.list(path)
        if (!guard.isCurrent(token)) return
        setDirs((state) => ({ ...state, [path]: { status: 'ready', entries } }))
        recordVisits(path, entries)
      } catch (caught) {
        if (!guard.isCurrent(token)) return
        const message = caught instanceof Error ? caught.message : String(caught)
        setDirs((state) => ({ ...state, [path]: { status: 'error', message } }))
      }
    },
    [recordVisits, guard, token],
  )

  /**
   * 整树重读：串行读给定目录集合，成功就地替换该节点、失败只把该节点置错误态。
   * 连接/重连后恢复已展开链与头部「刷新」共用这一入口，避免两套实现漂移。
   * `read` 记录真正读成功的目录，供刷新校准选中项时判断「可不可以断定它不存在」。
   * 数据源已切换时返回 undefined。
   */
  const reloadTree = useCallback(
    async (targets: readonly string[]): Promise<{ present: Set<string>; read: Set<string> } | undefined> => {
      const current = sourceRef.current
      if (!current) return undefined
      if (!guard.isCurrent(token)) return undefined
      const present = new Set<string>()
      const read = new Set<string>()
      for (const path of targets) {
        try {
          const entries = await current.list(path)
          if (!guard.isCurrent(token)) return undefined
          setDirs((state) => ({ ...state, [path]: { status: 'ready', entries } }))
          recordVisits(path, entries)
          read.add(path)
          for (const entry of entries) present.add(entry.path)
        } catch (caught) {
          if (!guard.isCurrent(token)) return undefined
          const message = caught instanceof Error ? caught.message : String(caught)
          setDirs((state) => ({ ...state, [path]: { status: 'error', message } }))
        }
      }
      return { present, read }
    },
    [recordVisits, guard, token],
  )

  // 换数据源（首个连接、断线重连）或旧删除完成时重读根与已展开链，恢复/校准当前视图。
  useEffect(() => {
    if (!sourceToken) return
    const targets = [root, ...expanded].filter((path, index, all) => all.indexOf(path) === index)
    void reloadTree(targets)
    // 展开链的变化由展开动作自己负责加载；这里只响应数据源换代与删除后的显式校准。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceToken, root, reloadTree, reloadNonce])

  // 传输进度由主进程推送；按会话过滤，多主机的面板才不会互相串进度。
  useEffect(() => {
    return transferApi.onProgress((progress) => {
      if (!props.sessionId || progress.sessionId !== props.sessionId) return
      const percent = progress.total > 0 ? Math.round((progress.transferred / progress.total) * 100) : 0
      setTransfer({
        id: progress.transferId,
        text: `${progress.direction === 'upload' ? '上传' : '下载'} ${progress.name} ${percent}%`,
      })
    })
  }, [props.sessionId])

  // 整次传输结束后保留 600ms 再收；新进度会清掉 settled，effect 随之取消旧计时器。
  useEffect(() => {
    if (!transfer?.settled) return
    const timer = window.setTimeout(() => {
      setTransfer((current) => (current?.settled ? null : current))
    }, 600)
    return () => window.clearTimeout(timer)
  }, [transfer])

  const followTo = useCallback(
    (path: string): void => {
      const chain = cwdChain(path, rootRef.current)
      if (chain.length === 0) return
      setExpanded((current) => new Set([...current, ...chain]))
      for (const link of chain) if (!dirsRef.current[link]) void load(link)
    },
    [load],
  )

  // 跟随远端 cwd：放到定时器里执行，避免 effect 体内同步 setState。
  useEffect(() => {
    if (!props.followEnabled || !followCwd || pausedFollow) return
    const timer = setTimeout(() => followTo(followCwd), 0)
    return () => clearTimeout(timer)
  }, [followCwd, props.followEnabled, pausedFollow, followTo])

  const toggle = (entry: TreeEntry): void => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(entry.path)) {
        next.delete(entry.path)
        return next
      }
      next.add(entry.path)
      if (!dirsRef.current[entry.path]) void load(entry.path)
      return next
    })
  }

  /** 手动浏览目录即视为接管面板，暂停自动跟随。普通单击目录与 Shift 退化单击目录共用。 */
  const activateEntry = (entry: TreeEntry): void => {
    setPausedFollow(true)
    toggle(entry)
  }

  /** 全部折叠：清空展开集合，只留根（根永远展开，否则面板会空成一片）。 */
  const collapseAll = (): void => {
    setExpanded(new Set([root]))
  }

  const rows = useMemo<TreeRow[]>(() => {
    const result: TreeRow[] = []
    const walk = (path: string, depth: number): void => {
      const state = dirs[path]
      if (!state || state.status !== 'ready') return
      for (const entry of state.entries) {
        if (!showHidden && entry.isHidden) continue
        result.push({ entry, depth })
        if (entry.type === 'dir' && expanded.has(entry.path)) walk(entry.path, depth + 1)
      }
    }
    walk(root, 0)
    return result
  }, [dirs, expanded, showHidden, root])

  /**
   * 标记注入：主进程已把 `changes` 的键换算成相对面板根，这里只需按相对路径查表。
   */
  const markedRows = useMemo<TreeRow[]>(() => {
    const changes = props.gitChanges
    if (!changes) return rows
    return rows.map(({ entry, depth }) => ({ entry: { ...entry, git: gitMarkOf(entry, changes, root) }, depth }))
  }, [rows, props.gitChanges, root])

  const loadingPaths = useMemo(
    () => new Set(Object.entries(dirs).filter(([, state]) => state.status === 'loading').map(([path]) => path)),
    [dirs],
  )
  const errorPaths = useMemo(
    () =>
      new Map(
        Object.entries(dirs)
          .filter(([, state]) => state.status === 'error')
          .map(([path, state]) => [path, state.status === 'error' ? state.message : '']),
      ),
    [dirs],
  )

  const visibleEntries = useMemo(() => markedRows.map((row) => row.entry), [markedRows])
  const visibleByPath = useMemo(
    () => new Map(visibleEntries.map((entry) => [entry.path, entry])),
    [visibleEntries],
  )
  /**
   * 已加载树的先序（含隐藏与折叠条目），用于删除目标排序与归一；
   * 不按 expanded/showHidden 过滤，否则藏在折叠目录与隐藏开关下的已选项会被漏掉。
   */
  const loadedEntries = useMemo(() => {
    const result: TreeEntry[] = []
    const seen = new Set<string>()
    const walk = (path: string): void => {
      const state = dirs[path]
      if (!state || state.status !== 'ready') return
      for (const entry of state.entries) {
        if (seen.has(entry.path)) continue
        seen.add(entry.path)
        result.push(entry)
        if (entry.type === 'dir' && dirs[entry.path]) walk(entry.path)
      }
    }
    walk(root)
    return result
  }, [dirs, root])
  const deleteTargets = useMemo(
    () => normalizeDeleteTargets(selection.entries.values(), loadedEntries, root),
    [selection, loadedEntries, root],
  )
  const selectedPaths = useMemo(() => new Set(selection.entries.keys()), [selection])
  const soleSelectedPath = selection.entries.size === 1 ? selection.entries.keys().next().value : undefined
  const singleSelected = soleSelectedPath === undefined ? undefined : visibleByPath.get(soleSelectedPath)
  const visibleAnchorEntry = selection.anchor === undefined ? undefined : visibleByPath.get(selection.anchor)
  // 落点按锚点：折叠/隐藏后锚点行不再可见，但选中时记录的条目仍在选择集合里。
  const anchorEntry =
    selection.anchor === undefined ? undefined : (selection.entries.get(selection.anchor) ?? visibleAnchorEntry)
  const rootState = dirs[root]

  const refreshTree = async (): Promise<void> => {
    // 刷新是用户的显式动作：目录树与 git 标记一起重查，否则标记会停在上一次的状态。
    props.onRefreshGit?.()
    const targets = [root, ...expanded].filter((path, index, all) => all.indexOf(path) === index)
    const result = await reloadTree(targets)
    if (!result) return
    // 每个已选项单独校准：父目录读成功且条目确实不在才移除；读失败不动它。
    setSelection((current) => pruneMissingSelected(current, result.read, result.present, root))
  }

  /** 搜索入口：展开内联输入框；再点一次收起，进行中的搜索随之取消。 */
  const toggleSearch = (): void => {
    if (searchOpen) closeSearch()
    else setSearchOpen(true)
  }

  /** 关闭搜索即回到原树：展开集合不动，所以恢复时仍是搜索前的层级。 */
  const closeSearch = (): void => {
    searchRunRef.current?.controller.abort()
    searchRunRef.current = null
    setSearchOpen(false)
    setSearchQuery('')
    setSearchView(null)
  }

  /**
   * 开始一次搜索：每次自建 AbortController，旧的一次先中止；
   * 结果晚到时用「还算不算当前这次」与数据源令牌两道守卫丢弃。
   */
  const runSearch = (text: string): void => {
    const current = sourceRef.current
    const search = current?.search
    const query = text.trim()
    if (!current || !search) return
    // 清空输入再回车：回到原树，但保留搜索条供继续输入。
    if (!query) {
      searchRunRef.current?.controller.abort()
      searchRunRef.current = null
      setSearchView(null)
      return
    }
    searchRunRef.current?.controller.abort()
    const controller = new AbortController()
    const run: SearchRun = { controller, cancelled: false }
    searchRunRef.current = run
    setSearchQuery(query)
    setSearchView({ status: 'running', query, cancelling: false })
    void (async () => {
      try {
        const entries = await search(current.root, query, controller.signal)
        if (searchRunRef.current !== run || !guard.isCurrent(token)) return
        searchRunRef.current = null
        setSearchView({
          status: 'done',
          query,
          entries,
          cancelled: run.cancelled,
          truncated: entries.length >= SEARCH_MAX_RESULTS,
        })
      } catch (caught) {
        if (searchRunRef.current !== run || !guard.isCurrent(token)) return
        searchRunRef.current = null
        setSearchView({
          status: 'error',
          query,
          message: caught instanceof Error ? caught.message : String(caught),
        })
      }
    })()
  }

  /** 取消只置标记并 abort；骨架会在下一次 await 后带着已得结果返回，因此列表不丢。 */
  const cancelSearch = (): void => {
    const run = searchRunRef.current
    if (!run || run.cancelled) return
    run.cancelled = true
    run.controller.abort()
    setSearchView((state) => (state?.status === 'running' ? { ...state, cancelling: true } : state))
  }

  /** 点命中项：回到树并展开到它（目录进入它、文件展开父链），选中同步过去。 */
  const revealHit = (entry: TreeEntry): void => {
    const target = entry.type === 'dir' ? entry.path : parentOf(entry.path, root)
    closeSearch()
    followTo(target)
    setSelection(selectionFromEntries([entry], entry.path))
  }

  const runAction = async (
    action: () => Promise<void>,
    describeError: (caught: unknown) => string = describeFailure,
  ): Promise<void> => {
    setActionError(null)
    setActionNotice(null)
    try {
      await action()
    } catch (caught) {
      setActionError(describeError(caught))
    }
  }

  /** 新建目录的落点：选中的目录，选中文件时取其父目录，都没有就用根。 */
  const targetParent = (): string => {
    // 单选沿用「选中项」；多选时没有右键命中项才退回锚点（锚点可能已被 Ctrl 切换成未选中）。
    const target = selection.entries.size > 1 ? anchorEntry : singleSelected
    if (!target) return root
    return target.type === 'dir' ? target.path : parentOf(target.path, root)
  }

  /** 上传落点：右键的那一项优先，否则沿用「选中目录优先」的既有规则。 */
  const uploadTarget = (entry: TreeEntry | undefined): string => {
    if (!entry) return targetParent()
    return entry.type === 'dir' ? entry.path : parentOf(entry.path, root)
  }

  const settleTransfer = (): void => {
    setTransfer((current) => (current ? { ...current, settled: true } : current))
  }

  const showSkipped = (skipped: string[]): void => {
    if (skipped.length > 0) setActionNotice(`已跳过 ${skipped.length} 项：${skipped.join('、')}`)
  }

  const startUpload = async (entry: TreeEntry | undefined, mode: 'files' | 'folders'): Promise<void> => {
    if (!source || !props.sessionId || removing !== null) return
    const sessionId = props.sessionId
    const remoteDir = uploadTarget(entry)
    try {
      const { paths } =
        mode === 'files' ? await transferApi.pickUploadFiles() : await transferApi.pickUploadFolders()
      if (paths.length === 0) return
      const candidates: FsUploadCandidate[] = paths.map((localPath) => ({ localPath }))
      await acceptUpload(remoteDir, candidates, async (conflictChoice) => {
        const { skipped } = await transferApi.upload(sessionId, remoteDir, paths, conflictChoice)
        showSkipped(skipped)
      })
    } catch (caught) {
      setActionNotice(null)
      setActionError(describePathFailure(caught))
    }
  }

  /** 有真实磁盘路径的拖入项走路径上传；拿不到路径的内存 File 退回字节上传。 */
  const startDropUpload = async (remoteDir: string, files: File[]): Promise<void> => {
    if (files.length === 0 || !props.sessionId || removing !== null) return
    const sessionId = props.sessionId
    try {
      const localPaths: string[] = []
      const memoryFiles: File[] = []
      for (const file of files) {
        const localPath = transferApi.getPathForFile(file)
        if (localPath) localPaths.push(localPath)
        else memoryFiles.push(file)
      }
      const candidates: FsUploadCandidate[] = [
        ...localPaths.map((localPath) => ({ localPath })),
        ...memoryFiles.map((file) => ({ name: file.name })),
      ]
      await acceptUpload(remoteDir, candidates, async (conflictChoice) => {
        if (localPaths.length > 0) {
          const { skipped } = await transferApi.upload(sessionId, remoteDir, localPaths, conflictChoice)
          showSkipped(skipped)
        }
        for (const file of memoryFiles) {
          await transferApi.uploadBytes({
            sessionId,
            remoteDir,
            name: file.name,
            data: await file.arrayBuffer(),
            conflict: conflictChoice,
          })
        }
      })
    } catch (caught) {
      setActionNotice(null)
      setActionError(describePathFailure(caught))
    }
  }

  /**
   * 上传（选文件/选文件夹/拖拽）共用的冲突检测：有同名项先弹窗，否则直接按覆盖走。
   * `upload` 只管真正落盘，冲突判定的口径因此只有一份。
   */
  const acceptUpload = async (
    remoteDir: string,
    candidates: FsUploadCandidate[],
    upload: ConflictableUpload,
  ): Promise<void> => {
    if (!props.sessionId) return
    const { conflicts } = await transferApi.checkConflicts(props.sessionId, remoteDir, candidates)
    if (conflicts.length === 0) {
      await runUpload(upload, 'overwrite', remoteDir)
      return
    }
    setConflict({ remoteDir, conflicts, upload })
  }

  const runUpload = async (
    upload: ConflictableUpload,
    conflictChoice: ConflictChoice,
    remoteDir: string,
  ): Promise<void> => {
    await runAction(async () => {
      await upload(conflictChoice)
      await load(remoteDir)
    }, describePathFailure)
    settleTransfer()
  }

  const removeSelection = async (request: RemoveRequest): Promise<void> => {
    if (!source || removingRef.current) return
    const targets: readonly TreeEntry[] = request.kind === 'batch' ? request.targets : [request.target]
    const activeToken = token
    removingRef.current = true
    setRemoving(
      request.kind === 'batch'
        ? { current: targets[0]!, index: 1, total: targets.length }
        : { current: request.target },
    )
    setActionError(null)
    setActionNotice(null)
    const failures: { target: TreeEntry; message: string }[] = []
    let removed = 0
    try {
      if (request.kind === 'batch') {
        for (let index = 0; index < targets.length; index += 1) {
          const target = targets[index]!
          setRemoving({ current: target, index: index + 1, total: targets.length })
          try {
            await source.remove(target.path, target.type === 'dir' ? 'dir' : 'file')
            removed += 1
          } catch (caught) {
            // 目标彼此独立：一个失败只停它自己，继续后面的目标，最后统一汇报。
            failures.push({ target, message: describePathFailure(caught) })
          }
        }
        if (failures.length === 0) {
          setActionNotice(`已删除 ${removed} 项`)
        } else {
          setActionNotice(`已删除 ${removed} 项，${failures.length} 项删除失败`)
          setActionError(
            failures.map((failure) => `删除失败：${failure.target.path}：${failure.message}`).join('\n'),
          )
        }
      } else {
        const target = request.target
        try {
          await source.remove(target.path, target.type === 'dir' ? 'dir' : 'file')
          removed = 1
          setActionNotice(`已删除${target.type === 'dir' ? '目录' : '文件'}：${target.path}`)
        } catch (caught) {
          const message = describePathFailure(caught)
          failures.push({ target, message })
          setActionError(`删除失败：${message}`)
        }
      }
    } finally {
      const stillCurrent = guard.isCurrent(activeToken)
      if (stillCurrent) {
        const insideAny = (path: string): boolean =>
          targets.some((target) => isAtOrUnder(path, target.path, root))
        setSelection((current) => withoutSelected(current, insideAny))
        setExpanded((current) => {
          const next = new Set(current)
          for (const path of current) if (insideAny(path)) next.delete(path)
          return next
        })
        setDirs((current) => {
          const next = { ...current }
          for (const path of Object.keys(next)) if (insideAny(path)) delete next[path]
          return next
        })
      }
      removingRef.current = false
      setRemoving(null)
      if (!stillCurrent) {
        // 旧一代的删除收尾不得改写新一代的选择/展开/缓存；只触发当前数据源重新校准。
        setReloadNonce((current) => current + 1)
      } else if (request.kind === 'batch') {
        // 只保留确认已不存在的失败目标；父目录读失败时不能断定它消失，仍保留为选中。
        // 全部成功时无论删除期间如何点选，最终选择都收敛为空。
        const parents = [...new Set(targets.map((target) => parentOf(target.path, root)))]
        const result = await reloadTree(parents)
        if (!result || !guard.isCurrent(activeToken)) {
          setReloadNonce((current) => current + 1)
        } else {
          const survivors = failures
            .filter(({ target }) => {
              const parent = parentOf(target.path, root)
              return !result.read.has(parent) || result.present.has(target.path)
            })
            .map(({ target }) => target)
          const entries = new Map(survivors.map((target) => [target.path, target]))
          setSelection((current) => ({
            entries,
            anchor: current.anchor !== undefined && entries.has(current.anchor) ? current.anchor : undefined,
          }))
        }
      } else {
        await load(parentOf(request.target.path, root))
        if (!guard.isCurrent(activeToken)) setReloadNonce((current) => current + 1)
      }
    }
  }

  const startDownload = async (entry: TreeEntry | undefined): Promise<void> => {
    const target = entry ?? singleSelected
    if (!props.sessionId || !target || target.type === 'dir') return
    const { path } = await transferApi.pickDownloadDir()
    if (!path) return
    await runAction(async () => {
      await transferApi.download(props.sessionId ?? '', target.path, path).then(() => undefined)
    })
    settleTransfer()
  }

  /** 右键菜单项：隐藏文件开关常驻；文件操作只在选中节点时出现。 */
  const menuItems = (entry: TreeEntry | undefined): MenuItem[] => {
    const hiddenLabel = showHidden ? '不显示隐藏文件' : '显示隐藏文件'
    const toggleHidden: MenuItem = { label: hiddenLabel, testid: 'menu-hidden', onSelect: () => setShowHidden(!showHidden) }
    const busy = removing !== null
    const count = selection.entries.size
    if (!entry) {
      return [
        {
          label: '新建目录',
          testid: 'menu-new-folder',
          disabled: busy,
          onSelect: () => setPrompt({ mode: 'mkdir', parent: root, value: '' }),
        },
        toggleHidden,
      ]
    }
    const items: MenuItem[] = [
      {
        label: '新建目录',
        testid: 'menu-new-folder',
        disabled: busy,
        onSelect: () => setPrompt({ mode: 'mkdir', parent: uploadTarget(entry), value: '' }),
      },
    ]
    if (entry.path !== root) {
      items.push({
        label: '重命名',
        testid: 'menu-rename',
        disabled: busy || count > 1,
        onSelect: () => setPrompt({ mode: 'rename', path: entry.path, value: entry.name }),
      })
      items.push({
        label: count > 1 ? `删除 ${deleteTargets.length} 项` : '删除',
        testid: 'menu-delete',
        disabled: busy,
        onSelect: () =>
          setConfirmRemove(
            count > 1 ? { kind: 'batch', targets: deleteTargets } : { kind: 'single', target: entry },
          ),
      })
    }
    if (source?.supportsTransfer) {
      items.push({
        label: '上传文件…',
        testid: 'menu-upload',
        disabled: busy,
        onSelect: () => void startUpload(entry, 'files'),
      })
      items.push({
        label: '上传文件夹…',
        testid: 'menu-upload-folder',
        disabled: busy,
        onSelect: () => void startUpload(entry, 'folders'),
      })
      if (entry.type !== 'dir') {
        items.push({
          label: '下载',
          testid: 'menu-download',
          disabled: count > 1,
          onSelect: () => void startDownload(entry),
        })
      }
    }
    items.push(toggleHidden)
    return items
  }

  const followText = !props.followEnabled
    ? '跟随已在设置中关闭'
    : pausedFollow
      ? '已暂停跟随'
      : followCwd
        ? `跟随 ${followCwd}`
        : source
          ? input.kind === 'local'
            ? '跟随不可用（本地 shell 未上报目录）'
            : '跟随不可用（远端未上报目录）'
          : ''

  const title = input.kind === 'hidden' ? '' : input.title
  const searchResults = searchView?.status === 'done' ? searchView.entries : undefined
  const searchState: 'running' | 'done' | 'partial' | 'error' = !searchView
    ? 'done'
    : searchView.status === 'running'
      ? 'running'
      : searchView.status === 'error'
        ? 'error'
        : searchView.cancelled || searchView.truncated
          ? 'partial'
          : 'done'
  const searchStatus = !searchView
    ? ''
    : searchView.status === 'running'
      ? searchView.cancelling
        ? '正在取消搜索…'
        : `正在搜索「${searchView.query}」…`
      : searchView.status === 'error'
        ? `搜索失败：${searchView.message}`
        : searchView.cancelled
          ? `已取消，保留已找到的 ${searchView.entries.length} 项（未搜完）`
          : searchView.truncated
            ? `已找到 ${searchView.entries.length} 项（达到 ${SEARCH_MAX_RESULTS} 条上限，未搜完）`
            : searchView.entries.length === 0
              ? `没有匹配「${searchView.query}」的条目`
              : `找到 ${searchView.entries.length} 项`
  const mutationsDisabled = removing !== null

  return (
    <div className="files">
      <div className="files__head">
        <span className="files__title" data-testid="files-title" title={title}>
          {title}
        </span>
        <div className="files__ops">
          <HeadButton
            testid="files-search"
            label="搜索文件"
            disabled={!source?.search}
            expanded={searchOpen}
            onClick={toggleSearch}
          >
            <SearchIcon />
          </HeadButton>
          <HeadButton
            testid="files-new-file"
            label="新建文件"
            disabled={!source || mutationsDisabled}
            onClick={() => setPrompt({ mode: 'newFile', parent: targetParent(), value: '' })}
          >
            <FilePlusIcon />
          </HeadButton>
          <HeadButton
            testid="files-new-folder"
            label="新建目录"
            disabled={!source || mutationsDisabled}
            onClick={() => setPrompt({ mode: 'mkdir', parent: targetParent(), value: '' })}
          >
            <FolderPlusIcon />
          </HeadButton>
          <HeadButton testid="files-refresh" label="刷新" disabled={!source} onClick={() => void refreshTree()}>
            <RefreshIcon />
          </HeadButton>
          <HeadButton testid="files-collapse-all" label="全部折叠" disabled={!source} onClick={collapseAll}>
            <CollapseIcon />
          </HeadButton>
        </div>
      </div>

      {searchOpen && (
        <div className="files__search" data-testid="files-search-bar">
          <span className="files__search-icon" aria-hidden="true">
            <SearchIcon />
          </span>
          <input
            ref={searchInputRef}
            className="files__search-input"
            data-testid="files-search-input"
            aria-label="搜索文件"
            placeholder="在当前目录内搜索，回车开始"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                runSearch(searchQuery)
              } else if (event.key === 'Escape') {
                event.preventDefault()
                closeSearch()
              }
            }}
          />
          {searchView?.status === 'running' && (
            <button
              type="button"
              className="files__search-btn"
              data-testid="files-search-cancel"
              disabled={searchView.cancelling}
              onClick={cancelSearch}
            >
              {searchView.cancelling ? '取消中…' : '取消'}
            </button>
          )}
          <button
            type="button"
            className="files__search-btn"
            data-testid="files-search-close"
            aria-label="关闭搜索"
            onClick={closeSearch}
          >
            关闭
          </button>
        </div>
      )}

      <div className="files__follow">
        <span className="files__follow-text">{followText}</span>
        {pausedFollow && props.followEnabled && (
          <button type="button" className="files__follow-btn" onClick={() => setPausedFollow(false)}>
            恢复跟随
          </button>
        )}
      </div>

      {transfer && (
        <div className="files__transfer">
          {transfer.text}
          <button
            type="button"
            className="files__transfer-cancel"
            onClick={() => {
              void transferApi.cancelTransfer(transfer.id)
            }}
          >
            取消
          </button>
        </div>
      )}
      {removing && (
        <div className="files__notice files__deleting" role="status" data-testid="files-deleting">
          {removing.total !== undefined && removing.index !== undefined
            ? `正在删除 ${removing.index}/${removing.total}：${removing.current.path}…`
            : `正在删除${removing.current.type === 'dir' ? '目录' : '文件'}：${removing.current.path}…`}
        </div>
      )}
      {actionError && <div className="files__error">{actionError}</div>}
      {actionNotice && (
        <div className="files__notice" data-testid="files-action-notice">
          {actionNotice}
        </div>
      )}
      {!source && props.connectionState === 'connecting' && <div className="files__empty">正在连接主机…</div>}
      {!source && (props.connectionState === 'closed' || props.connectionState === 'failed') && (
        <div className="files__error">连接已断开：未完成的读取与传输已取消，重连后自动恢复</div>
      )}
      {source && rootState?.status === 'error' && (
        <div className="files__error">无法读取根目录：{rootState.message}</div>
      )}
      {source && rootState?.status === 'ready' && rows.length === 0 && !searchOpen && (
        <div className="files__empty">目录为空</div>
      )}

      {searchOpen && searchView ? (
        // 搜索态替换树：结果用扁平列表；关闭搜索后重画原树，展开集合从未被清空。
        <div className="files__search-body">
          <div className="files__search-status" data-testid="files-search-status" data-state={searchState}>
            {searchStatus}
          </div>
          {searchResults && searchResults.length > 0 && (
            <SearchResults
              root={root}
              entries={searchResults}
              selectedPaths={selectedPaths}
              onSelect={(entry) => setSelection(selectionFromEntries([entry], entry.path))}
              onActivate={revealHit}
            />
          )}
        </div>
      ) : (
        <TreeView
          rows={markedRows}
          expanded={expanded}
          selectedPaths={selectedPaths}
          cwdPath={followCwd}
          loadingPaths={loadingPaths}
          errorPaths={errorPaths}
          uiSize={props.uiSize}
          acceptsDrop={Boolean(source?.supportsTransfer) && !mutationsDisabled}
          onSelect={(entry, gesture) => {
            // Shift 的锚点不可见时退化为普通单击：也要像普通单击目录那样展开/折叠。
            const degraded = gesture === 'range' && visibleAnchorEntry === undefined
            setSelection((current) =>
              applySelectGesture(current, entry, degraded ? 'single' : gesture, visibleEntries),
            )
            if (degraded && entry.type === 'dir') activateEntry(entry)
          }}
          onClearSelection={() => setSelection(EMPTY_SELECTION)}
          onActivate={activateEntry}
          onOpenFile={(entry) => setOpenFile(entry)}
          onContextMenu={(entry, x, y) => {
            if (entry) {
              setSelection((current) =>
                current.entries.has(entry.path) ? current : selectionFromEntries([entry], entry.path),
              )
            }
            setMenu({ entry, x, y })
          }}
          onDrop={(files, target) => {
            if (mutationsDisabled) return
            void startDropUpload(uploadTarget(target), files)
          }}
        />
      )}

      <div className="files__statusbar" data-testid="files-statusbar">
        <StatusButton
          testid="files-status-hidden"
          label={showHidden ? '显示隐藏文件' : '不显示隐藏文件'}
          pressed={showHidden}
          onClick={() => setShowHidden(!showHidden)}
        >
          <EyeIcon open={showHidden} />
        </StatusButton>
        {source?.supportsTransfer && (
          <>
            <StatusButton
              testid="files-status-upload"
              label="上传"
              disabled={mutationsDisabled}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect()
                setUploadMenu({ x: rect.left, y: rect.top - 4 })
              }}
            >
              <UploadIcon />
            </StatusButton>
            <StatusButton
              testid="files-status-download"
              label="下载"
              disabled={!singleSelected || singleSelected.type === 'dir'}
              onClick={() => void startDownload(undefined)}
            >
              <DownloadIcon />
            </StatusButton>
          </>
        )}
        <StatusButton testid="files-status-collapse" label="收起文件面板" onClick={() => props.onCollapse?.()}>
          <CollapsePanelIcon />
        </StatusButton>
        {selection.entries.size > 1 && (
          <span className="files__selection-count" data-testid="files-selection-count">
            已选择 {selection.entries.size} 项
          </span>
        )}
        <span className="files__root" title={root}>
          {root}
        </span>
      </div>

      {menu && (
        <Menu x={menu.x} y={menu.y} items={menuItems(menu.entry)} onClose={() => setMenu(null)} />
      )}

      {uploadMenu && (
        <Menu
          x={uploadMenu.x}
          y={uploadMenu.y}
          placement="above"
          items={[
            {
              label: '上传文件…',
              testid: 'files-upload-file',
              onSelect: () => void startUpload(undefined, 'files'),
            },
            {
              label: '上传文件夹…',
              testid: 'files-upload-folder',
              onSelect: () => void startUpload(undefined, 'folders'),
            },
          ]}
          onClose={() => setUploadMenu(null)}
        />
      )}

      {prompt && (
        <PromptDialog
          title={prompt.mode === 'mkdir' ? '新建目录' : prompt.mode === 'newFile' ? '新建文件' : '重命名'}
          label={prompt.mode === 'mkdir' ? '目录名' : prompt.mode === 'newFile' ? '文件名' : '新名称'}
          initialValue={prompt.value}
          confirmText={prompt.mode === 'mkdir' || prompt.mode === 'newFile' ? '创建' : '保存'}
          onCancel={() => setPrompt(null)}
          onSubmit={(value) => {
            const name = value.trim()
            if (!name || !source || mutationsDisabled) return
            const current = prompt
            setPrompt(null)
            void runAction(async () => {
              if (current.mode === 'mkdir') {
                await source.mkdir(joinPath(current.parent, name, root))
                await load(current.parent)
              } else if (current.mode === 'newFile') {
                await source.writeFile(joinPath(current.parent, name, root))
                await load(current.parent)
              } else {
                const from = current.path
                const to = joinPath(parentOf(from, root), name, root)
                await source.rename(from, to)
                if (guard.isCurrent(token)) {
                  setSelection((previous) => {
                    const existing = previous.entries.get(from)
                    return existing ? renameSelected(previous, from, to, { ...existing, name, path: to }) : previous
                  })
                }
                await load(parentOf(from, root))
              }
            })
          }}
        />
      )}

      {conflict && (
        <ConflictDialog
          names={conflict.conflicts.map((item) => item.name)}
          overwriteDisabled={conflict.conflicts.some((item) => item.mismatch)}
          onCancel={() => setConflict(null)}
          onChoose={(choice) => {
            const current = conflict
            setConflict(null)
            void runUpload(current.upload, choice, current.remoteDir)
          }}
        />
      )}

      {confirmRemove && (
        <ConfirmDialog
          title={
            confirmRemove.kind === 'single'
              ? `删除${confirmRemove.target.type === 'dir' ? '目录' : '文件'}`
              : `删除 ${confirmRemove.targets.length} 项`
          }
          message={
            confirmRemove.kind === 'single'
              ? confirmRemove.target.type === 'dir'
                ? `将永久删除目录：${confirmRemove.target.path}。该目录及其中的所有内容（包括隐藏项）将一并删除，此操作不可撤销。`
                : `将永久删除文件：${confirmRemove.target.path}。此操作不可撤销。`
              : `将永久删除以下 ${confirmRemove.targets.length} 项：`
          }
          confirmText="删除"
          onCancel={() => setConfirmRemove(null)}
          onConfirm={() => {
            const request = confirmRemove
            setConfirmRemove(null)
            void removeSelection(request)
          }}
        >
          {confirmRemove.kind === 'batch' && (
            <>
              <ul className="files__delete-paths" data-testid="files-delete-paths">
                {confirmRemove.targets.map((target) => (
                  <li key={target.path}>{target.path}</li>
                ))}
              </ul>
              <p>其中目录及其中的所有内容（包括隐藏项）将一并永久删除，此操作不可撤销。</p>
            </>
          )}
        </ConfirmDialog>
      )}

      {openFile && (
        <FileDialog
          key={openFile.path}
          file={openFile}
          source={source}
          onClose={() => setOpenFile(null)}
          onDirtyChange={props.onDraftChange}
          onSaved={() => {
            props.onRefreshGit?.()
            void load(parentOf(openFile.path, root))
          }}
        />
      )}
    </div>
  )
}

/** 头部操作：低对比线性图标，悬停/按下/键盘聚焦都有可见反馈。 */
function HeadButton(props: {
  testid: string
  label: string
  disabled?: boolean
  /** 搜索按钮用它表达「内联搜索框是否展开」。 */
  expanded?: boolean
  onClick?: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      className="files__op"
      data-testid={props.testid}
      aria-label={props.label}
      aria-expanded={props.expanded}
      title={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  )
}

function StatusButton(props: {
  testid: string
  label: string
  pressed?: boolean
  disabled?: boolean
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      className="files__status-btn"
      data-testid={props.testid}
      aria-label={props.label}
      aria-pressed={props.pressed}
      title={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  )
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="M15.5 15.5L20 20" />
    </svg>
  )
}

function FilePlusIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M13 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9.5z" />
      <path d="M13 3.5v6h6" />
      <path d="M12 12v5M9.5 14.5h5" />
    </svg>
  )
}

function FolderPlusIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M3 7.5a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <path d="M12 10.5v5M9.5 13h5" />
    </svg>
  )
}

function RefreshIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M19 12a7 7 0 1 1-2.1-5" />
      <path d="M19.5 4.5V9H15" />
    </svg>
  )
}

function CollapseIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M6 6l5 5M11 6H6v5" />
      <path d="M18 18l-5-5M13 18h5v-5" />
    </svg>
  )
}

/** 收起面板：向右的尖角贴着右边框，暗示面板会收成右边缘的窄条。 */
function CollapsePanelIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M19 5v14" />
      <path d="M15 8l-4 4 4 4" />
    </svg>
  )
}

function EyeIcon({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z" />
      {open ? (
        <circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" />
      ) : (
        <path d="M4 4l16 16" />
      )}
    </svg>
  )
}

function UploadIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M12 16V4M7.5 8.5L12 4l4.5 4.5" />
      <path d="M4.5 16v2.5a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5V16" />
    </svg>
  )
}

function DownloadIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M12 4v12M7.5 11.5L12 16l4.5-4.5" />
      <path d="M4.5 16v2.5a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5V16" />
    </svg>
  )
}
