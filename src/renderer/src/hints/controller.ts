/**
 * 提示控制器：把回显对齐、候选生成、按键决策、提交入库四件事串起来，但自己不碰 DOM 与 xterm。
 * 终端接线只负责把「收到的按键文本」「解码后的输出」「键盘事件」喂进来，并把 display 画成虚影。
 */
import {
  DEFAULT_CANDIDATE_LIMIT,
  nextQuery,
  settleQuery,
  type CandidateQuery,
  type CandidateSeed,
  type CandidateSet,
} from './candidates'
import { decideKeyAction, type AcceptKey, type KeyEvent } from './decide-key'
import {
  canShowHints,
  createEchoState,
  reduceEcho,
  type EchoEvent,
  type EchoState,
} from './line-model'
import type { PathCandidate } from './path-candidates'

export type CandidateSources = {
  /** 普通候选：补全后的整行文本是当前输入的前缀延伸。 */
  seeds: readonly CandidateSeed[]
  /**
   * 路径候选：可能带引号（整行不再是输入的前缀延伸），需要整段重写 token。
   * 这类候选只参与唯一性判定与接受，不画虚影。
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

export type HintsControllerOptions = {
  /** 把字节写到远端（正常键入走 xterm 自己的路径，这里只发被拦截后的补全/回车）。 */
  send: (data: string) => void
  sources: (line: string) => CandidateSources | Promise<CandidateSources>
  acceptKey?: AcceptKey
  enabled?: boolean
  echoTimeoutMs?: number
  candidateLimit?: number
}

const EMPTY_DISPLAY: HintDisplay = { line: '', ghostText: null, candidateCount: 0 }

function isPromise<T>(value: T | Promise<T>): value is Promise<T> {
  return typeof (value as Promise<T>)?.then === 'function'
}

export class HintsController {
  private echo: EchoState = createEchoState()
  private candidates: CandidateSet | null = null
  private rewrites: readonly PathCandidate[] = []
  private query: CandidateQuery | null = null
  private suppressedLine: string | null = null
  private alternate = false
  private acceptKey: AcceptKey
  private enabled: boolean
  private readonly echoTimeoutMs: number
  private candidateLimit: number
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
    this.candidateLimit = options.candidateLimit ?? DEFAULT_CANDIDATE_LIMIT
  }

  get display(): HintDisplay {
    return this.current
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
    if (!enabled) this.clearCandidates()
    this.emit()
  }

  setAcceptKey(acceptKey: AcceptKey): void {
    this.acceptKey = acceptKey
  }

  setCandidateLimit(limit: number): void {
    this.candidateLimit = Math.max(1, Math.trunc(limit))
  }

  /** xterm onData：用户键入（含粘贴）的原始文本。 */
  input(data: string): void {
    if (data.length === 0) return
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
      if (char === '\x7f' || code < 0x20) {
        flush()
        this.dispatch({ t: 'control' })
        continue
      }
      printable += char
    }
    flush()
    this.afterEvent()
  }

  /** 已解码的远端输出文本（UTF-8 分帧由调用方处理）。 */
  output(text: string): void {
    if (text.length === 0) return
    this.dispatch({ t: 'output', text })
    this.afterEvent()
  }

  /** 返回 true 表示按键已被提示层消费，终端不得再产生字节。 */
  keydown(event: KeyEvent & { isComposing?: boolean }): boolean {
    if (event.isComposing) return false
    const action = decideKeyAction(
      {
        hintsEnabled: this.enabled,
        candidateCount: this.current.candidateCount,
        listVisible: false,
        // 回显对齐态下光标必然在行尾；任何光标移动都会先让模型进入未知态。
        cursorAtEnd: true,
        lineNonEmpty: this.echo.line.length > 0,
        acceptKey: this.acceptKey,
      },
      event,
    )
    if (!action.consume) return false

    if (action.acceptHint) {
      this.accept()
      return true
    }
    if (action.send !== undefined) {
      const text = typeof action.send === 'string' ? action.send : new TextDecoder().decode(action.send)
      this.sendInternal(text)
      if (text === '\r') this.commitEnter()
      else {
        this.dispatch({ t: 'send', text })
        this.afterEvent()
      }
      return true
    }
    // 消费但不发送：Esc 关闭提示；方向键只在候选列表展开时出现，MVP 不展开列表。
    if (event.key === 'Escape') this.suppress()
    return true
  }

  /** 全屏程序（alternate buffer）里整体挂起，退出后从新行重新对齐。 */
  setAlternate(alternate: boolean): void {
    if (this.alternate === alternate) return
    this.alternate = alternate
    this.dispatch({ t: alternate ? 'suspend' : 'reset' })
    this.clearCandidates()
    this.emit()
  }

  reset(): void {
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

  private commitEnter(): void {
    this.dispatch({ t: 'enter' })
    this.clearCandidates()
    this.afterEvent()
  }

  private accept(): void {
    const set = this.candidates
    const total = (set?.total ?? 0) + this.rewrites.length
    if (total !== 1) return
    const candidate = set?.total === 1 ? set.candidates[0] : undefined
    const rewrite = this.rewrites.length === 1 ? this.rewrites[0] : undefined

    if (rewrite) {
      // 加引号等场景要重写整个 token：退格逐字删掉，模型无法对齐，直接进未知态。
      this.sendInternal('\x7f'.repeat(rewrite.eraseCount))
      this.sendInternal(rewrite.insertText)
      this.dispatch({ t: 'control' })
      this.clearCandidates()
      this.afterEvent()
      return
    }

    if (!candidate) return
    const insert = candidate.text.startsWith(this.echo.line) ? candidate.text.slice(this.echo.line.length) : ''
    if (!insert) return
    this.sendInternal(insert)
    this.dispatch({ t: 'send', text: insert })
    this.clearCandidates()
    this.afterEvent()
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

  private scheduleTimeout(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    if (this.echo.pending.length === 0) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.dispatch({ t: 'timeout' })
      this.afterEvent()
    }, this.echoTimeoutMs)
  }

  private suppress(): void {
    this.suppressedLine = this.echo.line
    this.clearCandidates()
    this.emit()
  }

  private clearCandidates(): void {
    this.candidates = null
    this.rewrites = []
    this.query = null
  }

  private afterEvent(): void {
    this.recompute()
  }

  private recompute(): void {
    const showable =
      this.enabled &&
      canShowHints(this.echo) &&
      this.echo.line.length > 0 &&
      this.echo.line !== this.suppressedLine
    if (!showable) {
      this.candidates = null
      this.rewrites = []
      this.emit()
      return
    }

    const input = this.echo.line
    const query = nextQuery(this.query, input)
    this.query = query
    let result: CandidateSources | Promise<CandidateSources>
    try {
      result = this.options.sources(input)
    } catch {
      this.candidates = null
      this.rewrites = []
      this.emit()
      return
    }
    if (isPromise(result)) {
      result
        .then((sources) => this.settle(query, sources))
        .catch(() => {
          if (this.query?.token !== query.token) return
          this.candidates = null
          this.rewrites = []
          this.emit()
        })
      return
    }
    this.settle(query, result)
  }

  private settle(query: CandidateQuery, sources: CandidateSources): void {
    const current = this.query
    if (!current) return
    // 能直接画虚影的路径候选是普通后缀；带引号的是「重写 token」候选，不参与前缀匹配。
    const suffixPaths = (sources.paths ?? []).filter((path) => path.text.startsWith(query.input))
    const seeds = [
      ...sources.seeds,
      ...suffixPaths.map((path) => ({
        text: path.text,
        source: 'path' as const,
        lastUsed: path.lastUsed,
        useCount: path.useCount,
      })),
    ]
    const settled = settleQuery(current, { token: query.token, input: query.input, seeds }, this.candidateLimit)
    // 过期结果直接丢，绝不用旧输入算出的候选覆盖当前提示。
    if (!settled) return
    this.candidates = settled
    this.rewrites = (sources.paths ?? []).filter((path) => !path.text.startsWith(query.input))
    this.emit()
  }

  private emit(): void {
    const next = this.computeDisplay()
    this.current = next
    for (const listener of this.displayListeners) listener(next)
  }

  private computeDisplay(): HintDisplay {
    const set = this.candidates
    const rewrites = this.rewrites
    const total = (set?.total ?? 0) + rewrites.length
    const visible =
      this.enabled &&
      canShowHints(this.echo) &&
      this.echo.line.length > 0 &&
      this.echo.line !== this.suppressedLine &&
      total > 0
    if (!visible || !set) return { ...EMPTY_DISPLAY, line: this.echo.line }

    if (total !== 1) {
      return { line: this.echo.line, ghostText: null, candidateCount: total }
    }
    const candidate = set.total === 1 ? set.candidates[0] : undefined
    if (!candidate) return { line: this.echo.line, ghostText: null, candidateCount: 1 }
    const ghost = candidate.text.startsWith(this.echo.line) ? candidate.text.slice(this.echo.line.length) : null
    return { line: this.echo.line, ghostText: ghost || null, candidateCount: 1 }
  }
}
