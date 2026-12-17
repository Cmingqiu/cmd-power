/**
 * 提示控制器：把回显对齐、候选生成、按键决策、提交入库四件事串起来，但自己不碰 DOM 与 xterm。
 * 终端接线只负责把「收到的按键文本」「解码后的输出」「键盘事件」喂进来，并把 display 画成虚影、
 * 把 candidates() 画成候选浮层。
 */
import {
  DEFAULT_CANDIDATE_LIMIT,
  buildCandidateSet,
  compareCandidates,
  matchRanges,
  nextQuery,
  type CandidateQuery,
  type CandidateSeed,
  type CandidateSource,
} from './candidates'
import { decideKeyAction, type AcceptKey, type KeyEvent } from './decide-key'
import {
  canShowHints,
  createEchoState,
  createSshLineState,
  reduceEcho,
  reduceSshLine,
  sshCanShowHints,
  type EchoEvent,
  type EchoState,
  type SshLineEvent,
  type SshLineSnapshot,
  type SshLineState,
} from './line-model'
import type { PathCandidate } from './path-candidates'

export type CandidateSources = {
  /** 普通候选：补全后的整行文本是当前输入的前缀延伸。 */
  seeds: readonly CandidateSeed[]
  /**
   * 路径候选：可能带引号（整行不再是输入的前缀延伸），需要整段重写 token。
   * 后缀型走普通候选与虚影；重写型进同一份候选列表，只接受、不参与前缀匹配与虚影。
   */
  paths?: readonly PathCandidate[]
}

export type HintDisplay = {
  /** 已对齐的当前输入行。 */
  line: string
  /** 行内虚影文本；null 表示不显示。 */
  ghostText: string | null
  /** 可见候选数；多候选时只计数、不画虚影。 */
  candidateCount: number
}

/** 浮层展示用的候选视图；ranges 是输入命中片段在 text 里的下标区间（左闭右开）。 */
export type CandidateView = {
  text: string
  source: CandidateSource
  ranges: [number, number][]
}

export type HintsControllerOptions = {
  /** 把字节写到远端（正常键入走 xterm 自己的路径，这里只发被拦截后的补全/回车）。 */
  send: (data: string) => void
  sources: (line: string) => CandidateSources | Promise<CandidateSources>
  acceptKey?: AcceptKey
  enabled?: boolean
  echoTimeoutMs?: number
  candidateLimit?: number
  /** SSH 会话只画行内虚影，不展开候选浮层；按键也不为列表导航而拦截。 */
  inlineOnly?: boolean
}

const EMPTY_DISPLAY: HintDisplay = { line: '', ghostText: null, candidateCount: 0 }

type CandidateEntry = CandidateSeed & {
  /** 非空表示这是「重写型」路径候选（如加引号），接受时整段替换 token。 */
  rewrite?: PathCandidate
  /** 候选文本与命中区间在 settle 时一次算好，列表顺序不变就不必重算。 */
  view: CandidateView
}

function isPromise<T>(value: T | Promise<T>): value is Promise<T> {
  return typeof (value as Promise<T>)?.then === 'function'
}

function toView(input: string, candidate: CandidateSeed): CandidateView {
  return { text: candidate.text, source: candidate.source, ranges: matchRanges(input, candidate.text) }
}

export class HintsController {
  private echo: EchoState = createEchoState()
  private ssh: SshLineState = createSshLineState()
  private revision = 0
  /** 当前可见的全部候选（合并、排序、去重后，未按上限截断）；空数组表示没有可展示的候选。 */
  private entries: CandidateEntry[] = []
  private query: CandidateQuery | null = null
  private suppressedLine: string | null = null
  private alternate = false
  private acceptKey: AcceptKey
  private enabled: boolean
  private readonly echoTimeoutMs: number
  private readonly inlineOnly: boolean
  private candidateLimit: number
  private selected = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly displayListeners = new Set<(display: HintDisplay) => void>()
  private readonly commitListeners = new Set<(line: string) => void>()
  private readonly options: HintsControllerOptions
  private current: HintDisplay = EMPTY_DISPLAY

  constructor(options: HintsControllerOptions) {
    this.options = options
    this.acceptKey = options.acceptKey ?? 'tab'
    this.enabled = options.enabled ?? true
    this.echoTimeoutMs = options.echoTimeoutMs ?? 300
    this.inlineOnly = options.inlineOnly ?? false
    this.candidateLimit = Math.max(1, Math.trunc(options.candidateLimit ?? DEFAULT_CANDIDATE_LIMIT))
  }

  get display(): HintDisplay {
    return this.current
  }

  /** 本地输入修订号；探针取到快照时必须带回同一个号，迟到结果会被丢弃。 */
  get terminalRevision(): number {
    return this.revision
  }

  /** SSH 是否正在等待 xterm 当前输入行快照（恢复或校验预测）。 */
  get needsTerminalSnapshot(): boolean {
    return (
      this.inlineOnly &&
      this.enabled &&
      !this.alternate &&
      (this.ssh.phase === 'resyncing' || this.ssh.screenCheck)
    )
  }

  /** 已对齐且光标在行尾时，终端屏幕上应能看到这条输入；用于反推提示符锚点。 */
  get terminalAnchorLine(): string | null {
    if (!this.inlineOnly || !this.enabled || this.alternate) return null
    const state = this.ssh
    if (state.phase !== 'editing' || !state.trusted || !state.cursorAtEnd || state.submitted) return null
    return state.predictedLine
  }

  /** 新行还没开始键入、光标就在提示符末尾；控制键前的空提示符可以在此取锚点。 */
  get atFreshPrompt(): boolean {
    if (!this.inlineOnly || !this.enabled || this.alternate) return false
    const state = this.ssh
    return (
      state.phase === 'editing' &&
      !state.trusted &&
      !state.submitted &&
      state.pendingEcho.length === 0 &&
      state.predictedLine.length === 0 &&
      state.cursorAtEnd
    )
  }

  /** 当前浮层应列出的候选视图；受提示开关、回显对齐、alternate 与 Esc 抑制约束。 */
  candidates(): CandidateView[] {
    if (!this.isVisible() || this.inlineOnly) return []
    return this.cappedEntries().map((entry) => entry.view)
  }

  /** 当前高亮项在候选视图里的下标；列表未展开时为 0。 */
  get selectedIndex(): number {
    const count = this.cappedEntries().length
    if (count === 0) return 0
    return Math.min(Math.max(this.selected, 0), count - 1)
  }

  onDisplay(listener: (display: HintDisplay) => void): () => void {
    this.displayListeners.add(listener)
    return () => this.displayListeners.delete(listener)
  }

  onCommit(listener: (line: string) => void): () => void {
    this.commitListeners.add(listener)
    return () => this.commitListeners.delete(listener)
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
    if (!enabled) {
      this.clearCandidates()
      if (this.inlineOnly) {
        if (this.timer) {
          clearTimeout(this.timer)
          this.timer = undefined
        }
        this.ssh = createSshLineState()
        this.revision += 1
      }
    }
    this.emit()
  }

  setAcceptKey(acceptKey: AcceptKey): void {
    this.acceptKey = acceptKey
  }

  setCandidateLimit(limit: number): void {
    this.candidateLimit = Math.max(1, Math.trunc(limit))
    // 上限变化会改变浮层可见行数：夹住高亮并同步给浮层。
    this.selected = this.selectedIndex
    this.emit()
  }

  /** xterm onData：用户键入（含粘贴）的原始文本。 */
  input(data: string): void {
    if (data.length === 0) return
    if (this.inlineOnly) {
      this.inputSsh(data)
      return
    }
    // 本地 shell 开启 focus reporting 时，xterm 会在聚焦/失焦经 onData 送来 ESC[I / ESC[O。
    // 这不是键入：不参与回显对齐，否则会立刻把模型打成 unknown、首行提示全灭；
    // 字节仍由调用方原样发给远端（不在这里吞数据）。
    if (data === '\x1b[I' || data === '\x1b[O') return
    // Delete 在行尾本来就不改内容：不派发 control，避免一次无操作把提示打成未知态。
    if (data === '\x1b[3~') return
    if (data === '\r' || data === '\n') {
      this.commitEnter()
      return
    }
    if (data.startsWith('\x1b')) {
      this.dispatch({ t: 'control' })
      this.afterEvent()
      return
    }

    let printable = ''
    const flush = (): void => {
      if (!printable) return
      this.dispatch({ t: 'send', text: printable })
      printable = ''
    }
    for (const char of data) {
      if (char === '\r' || char === '\n') {
        flush()
        this.commitEnter()
        continue
      }
      const code = char.charCodeAt(0)
      if (char === '\x7f' || char === '\x08') {
        flush()
        this.dispatch({ t: 'erase' })
        continue
      }
      if (code < 0x20) {
        flush()
        this.dispatch({ t: 'control' })
        continue
      }
      printable += char
    }
    flush()
    this.afterEvent()
  }

  private inputSsh(data: string): void {
    if (!this.enabled || this.alternate) return
    if (data === '\x1b[I' || data === '\x1b[O') return
    if (data === '\x1b[3~' && this.ssh.phase === 'editing' && this.ssh.cursorAtEnd) return

    let changed = false
    if (data.startsWith('\x1b')) {
      this.transitionSsh({ t: 'control' })
      changed = true
    } else {
      let printable = ''
      const flush = (): void => {
        if (!printable) return
        this.transitionSsh({ t: 'send', text: printable })
        printable = ''
        changed = true
      }
      for (const char of data) {
        if (char === '\r' || char === '\n') {
          flush()
          this.transitionSsh({ t: 'enter' })
          changed = true
          continue
        }
        const code = char.charCodeAt(0)
        if (char === '\x7f' || char === '\x08') {
          flush()
          this.transitionSsh({ t: 'erase' })
          changed = true
          continue
        }
        if (code < 0x20) {
          flush()
          this.transitionSsh({ t: 'control' })
          changed = true
          continue
        }
        printable += char
      }
      flush()
    }
    if (!changed) return
    this.revision += 1
    this.afterEvent()
  }

  /** 已解码的远端输出文本（UTF-8 分帧由调用方处理）。 */
  output(text: string): void {
    if (text.length === 0) return
    if (this.inlineOnly) {
      if (!this.enabled || this.alternate) return
      this.transitionSsh({ t: 'output', text })
      this.afterEvent()
      return
    }
    this.dispatch({ t: 'output', text })
    this.afterEvent()
  }

  /** TerminalView 在远端输出稳定后送回 xterm 当前逻辑行；只接受当前修订号的快照。 */
  syncTerminalSnapshot(snapshot: SshLineSnapshot, revision: number): void {
    if (!this.inlineOnly || !this.enabled || this.alternate || revision !== this.revision) return
    this.transitionSsh({ t: 'snapshot', snapshot })
    this.afterEvent()
  }

  /** 返回 true 表示按键已被提示层消费，终端不得再产生字节。 */
  keydown(event: KeyEvent & { isComposing?: boolean }): boolean {
    if (event.isComposing) return false
    const line = this.activeLine
    const action = decideKeyAction(
      {
        hintsEnabled: this.enabled,
        candidateCount: this.isVisible() ? this.entries.length : 0,
        listVisible: this.listOpen,
        cursorAtEnd: this.inlineOnly ? this.ssh.cursorAtEnd : true,
        lineNonEmpty: line.length > 0,
        acceptKey: this.acceptKey,
      },
      event,
    )
    if (!action.consume) return false

    if (action.acceptHint) {
      this.acceptHighlighted()
      return true
    }
    if (action.send !== undefined) {
      const text = typeof action.send === 'string' ? action.send : new TextDecoder().decode(action.send)
      this.sendInternal(text)
      if (text === '\r') this.commitEnter()
      else if (this.inlineOnly) {
        this.transitionSsh({ t: 'send', text })
        this.revision += 1
        this.afterEvent()
      } else {
        this.dispatch({ t: 'send', text })
        this.afterEvent()
      }
      return true
    }
    // 消费但不发送：Esc 关闭浮层（抑制当前行）；方向键只在候选列表展开时被 decide-key 放行到这里。
    if (event.key === 'Escape') this.suppress()
    else if (event.key === 'ArrowUp') this.moveSelection(-1)
    else if (event.key === 'ArrowDown') this.moveSelection(1)
    return true
  }

  /** 鼠标点击浮层里的第 index 项：走与 Tab 相同的整行重写路径。 */
  acceptCandidate(index: number): boolean {
    if (!this.isVisible()) return false
    const entry = this.cappedEntries()[index]
    if (!entry) return false
    this.acceptEntry(entry)
    return true
  }

  /** 全屏程序（alternate buffer）里整体挂起，退出后从新行重新对齐。 */
  setAlternate(alternate: boolean): void {
    if (this.alternate === alternate) return
    this.alternate = alternate
    if (this.inlineOnly) {
      if (this.timer) {
        clearTimeout(this.timer)
        this.timer = undefined
      }
      this.ssh = createSshLineState()
      this.suppressedLine = null
      this.revision += 1
      this.clearCandidates()
      this.emit()
      return
    }
    this.dispatch({ t: alternate ? 'suspend' : 'reset' })
    this.clearCandidates()
    this.emit()
  }

  reset(): void {
    if (this.inlineOnly) {
      if (this.timer) {
        clearTimeout(this.timer)
        this.timer = undefined
      }
      this.ssh = createSshLineState()
      this.suppressedLine = null
      this.revision += 1
      this.clearCandidates()
      this.emit()
      return
    }
    this.dispatch({ t: 'reset' })
    this.clearCandidates()
    this.emit()
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    this.displayListeners.clear()
    this.commitListeners.clear()
  }

  private get listOpen(): boolean {
    return !this.inlineOnly && this.isVisible() && this.entries.length > 1
  }

  private get activeLine(): string {
    return this.inlineOnly ? this.ssh.predictedLine : this.echo.line
  }

  private isVisible(): boolean {
    if (this.inlineOnly) {
      return (
        this.enabled &&
        !this.alternate &&
        sshCanShowHints(this.ssh) &&
        this.ssh.predictedLine !== this.suppressedLine &&
        this.entries.length > 0
      )
    }
    return (
      this.enabled &&
      canShowHints(this.echo) &&
      this.echo.line.length > 0 &&
      this.echo.line !== this.suppressedLine &&
      this.entries.length > 0
    )
  }

  private cappedEntries(): CandidateEntry[] {
    return this.entries.slice(0, this.candidateLimit)
  }

  private commitEnter(): void {
    if (this.inlineOnly) {
      this.revision += 1
      this.transitionSsh({ t: 'enter' })
      this.clearCandidates()
      this.afterEvent()
      return
    }
    this.dispatch({ t: 'enter' })
    this.clearCandidates()
    this.afterEvent()
  }

  private acceptHighlighted(): void {
    if (!this.isVisible()) return
    const entry = this.cappedEntries()[this.selectedIndex]
    if (entry) this.acceptEntry(entry)
  }

  private acceptEntry(entry: CandidateEntry): void {
    const rewrite = entry.rewrite
    if (rewrite) {
      // 加引号等场景要重写整个 token：退格逐字删掉，再插入带引号文本。
      this.sendInternal('\x7f'.repeat(rewrite.eraseCount))
      this.sendInternal(rewrite.insertText)
      if (this.inlineOnly) {
        this.revision += 1
        this.transitionSsh({ t: 'control' })
        this.ssh = { ...this.ssh, resyncTyped: rewrite.insertText }
      } else {
        this.dispatch({ t: 'control' })
      }
      this.clearCandidates()
      this.afterEvent()
      return
    }

    const line = this.activeLine
    const insert = entry.text.startsWith(line) ? entry.text.slice(line.length) : ''
    if (!insert) {
      this.clearCandidates()
      this.afterEvent()
      return
    }
    this.sendInternal(insert)
    if (this.inlineOnly) {
      this.revision += 1
      this.transitionSsh({ t: 'send', text: insert })
    } else {
      this.dispatch({ t: 'send', text: insert })
    }
    this.clearCandidates()
    this.afterEvent()
  }

  private moveSelection(delta: number): void {
    const count = this.cappedEntries().length
    if (!this.listOpen || count === 0) return
    const current = Math.min(Math.max(this.selected, 0), count - 1)
    this.selected = (((current + delta) % count) + count) % count
    this.emit()
  }

  private sendInternal(text: string): void {
    if (!text) return
    this.options.send(text)
  }

  private dispatch(event: EchoEvent): void {
    const transition = reduceEcho(this.echo, event)
    this.echo = transition.state
    // Esc 的抑制只针对被取消的那一行；回车/重置/挂起后新行应当重新计算提示。
    if (event.t === 'enter' || event.t === 'reset' || event.t === 'suspend') this.suppressedLine = null
    if (transition.committed) {
      for (const listener of this.commitListeners) listener(transition.committed.line)
    }
    this.scheduleTimeout()
  }

  private transitionSsh(event: SshLineEvent): void {
    const transition = reduceSshLine(this.ssh, event)
    this.ssh = transition.state
    if (event.t === 'enter' || event.t === 'reset') this.suppressedLine = null
    if (transition.committed !== undefined) {
      for (const listener of this.commitListeners) listener(transition.committed)
    }
    this.scheduleTimeout()
  }

  private scheduleTimeout(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    const waiting = this.inlineOnly
      ? this.ssh.phase === 'editing' && this.ssh.pendingEcho.length > 0
      : this.echo.pending.length > 0
    if (!waiting) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (this.inlineOnly) this.transitionSsh({ t: 'timeout' })
      else this.dispatch({ t: 'timeout' })
      this.afterEvent()
    }, this.echoTimeoutMs)
  }

  private suppress(): void {
    this.suppressedLine = this.activeLine
    this.clearCandidates()
    this.emit()
  }

  private clearCandidates(): void {
    // 只清候选与高亮；版本号继续递增（不复用）：清空前发出的异步候选回来时对不上当前查询，不会回填。
    this.entries = []
    this.selected = 0
    if (this.query) this.query = { token: this.query.token + 1, input: this.query.input }
  }

  private afterEvent(): void {
    this.recompute()
  }

  private recompute(): void {
    const line = this.activeLine
    const showable = this.inlineOnly
      ? this.enabled &&
        !this.alternate &&
        sshCanShowHints(this.ssh) &&
        line.length > 0 &&
        line !== this.suppressedLine
      : this.enabled &&
        canShowHints(this.echo) &&
        line.length > 0 &&
        line !== this.suppressedLine
    if (!showable) {
      this.entries = []
      this.selected = 0
      this.emit()
      return
    }

    const input = line
    const query = nextQuery(this.query, input)
    this.query = query
    let result: CandidateSources | Promise<CandidateSources>
    try {
      result = this.options.sources(input)
    } catch {
      this.entries = []
      this.selected = 0
      this.emit()
      return
    }
    if (isPromise(result)) {
      result
        .then((sources) => this.settle(query, sources))
        .catch(() => {
          if (this.query?.token !== query.token) return
          this.entries = []
          this.selected = 0
          this.emit()
        })
      return
    }
    this.settle(query, result)
  }

  private settle(query: CandidateQuery, sources: CandidateSources): void {
    const current = this.query
    // 过期结果直接丢，绝不用旧输入算出的候选覆盖当前提示（token 与输入快照都要对上）。
    if (!current || current.token !== query.token || current.input !== query.input) return
    // 能直接画虚影的路径候选是普通后缀；带引号的是「重写 token」候选，不参与前缀匹配。
    const paths = sources.paths ?? []
    const suffixPaths = paths.filter((path) => path.text.startsWith(query.input))
    const seeds = [
      ...sources.seeds,
      ...suffixPaths.map((path) => ({
        text: path.text,
        source: 'path' as const,
        lastUsed: path.lastUsed,
        useCount: path.useCount,
      })),
    ]
    // 重写型路径候选与普通候选进同一份列表：先合并，再按同一套规则去重、排序，上限作用在合并后的全集上。
    const normal = buildCandidateSet(query.input, seeds, Number.MAX_SAFE_INTEGER)
    const entries: CandidateEntry[] = normal.candidates.map((candidate) => ({
      ...candidate,
      view: toView(query.input, candidate),
    }))
    const seen = new Set(entries.map((entry) => entry.text))
    for (const path of paths) {
      if (path.text.startsWith(query.input)) continue
      if (seen.has(path.text)) continue
      seen.add(path.text)
      const seed: CandidateSeed = {
        text: path.text,
        source: 'path',
        lastUsed: path.lastUsed,
        useCount: path.useCount,
      }
      entries.push({ ...seed, rewrite: path, view: toView(query.input, seed) })
    }
    entries.sort(compareCandidates)
    this.entries = entries
    this.selected = 0
    this.emit()
  }

  private emit(): void {
    const next = this.computeDisplay()
    this.current = next
    for (const listener of this.displayListeners) listener(next)
  }

  private computeDisplay(): HintDisplay {
    const line = this.activeLine
    if (!this.isVisible()) return { ...EMPTY_DISPLAY, line }

    if (this.entries.length !== 1) {
      const ghost = this.inlineOnly ? this.bestPresentableGhost() : null
      return { line, ghostText: ghost, candidateCount: this.entries.length }
    }
    const entry = this.entries[0]
    if (!entry || entry.rewrite) return { line, ghostText: null, candidateCount: 1 }
    const ghost = entry.text.startsWith(line) ? entry.text.slice(line.length) : null
    return { line, ghostText: ghost || null, candidateCount: 1 }
  }

  /** 只画能按当前输入前缀延伸的候选；重写型路径候选没有虚影，跳过它取下一个。 */
  private bestPresentableGhost(): string | null {
    const line = this.activeLine
    const entry = this.entries.find(
      (candidate) => !candidate.rewrite && candidate.text.startsWith(line) && candidate.text.length > line.length,
    )
    return entry ? entry.text.slice(line.length) : null
  }
}
