import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { AppSettings, TerminalPortMessage } from '../../../shared/ipc'
import { api } from '../api'
import type { AcceptKey } from '../hints/decide-key'
import { HintsController, type CandidateSources, type CandidateView } from '../hints/controller'
import type { HistoryEntry } from '../hints/history-rules'
import { historySeeds } from '../hints/history-rules'
import { pathCandidates, type PathEntry } from '../hints/path-candidates'
import {
  captureInputAnchor,
  readInputLine,
  type InputLineAnchor,
  type TerminalLineFrame,
} from '../hints/terminal-line'
import CompletionPopover from '../shell/CompletionPopover'
import type { TabKind } from '../tabs'
import { createGhostOverlay, type GhostOverlay } from './ghost-overlay'
import { readTerminalLineFrame } from './terminal-frame'
import TerminalWatermark from './TerminalWatermark'
import { createTerminal, type TerminalBundle } from './xterm'

export type TerminalHandle = {
  attach: (port: MessagePort) => void
  detach: () => void
  getSize: () => { cols: number; rows: number }
  focus: () => void
  writeNotice: (text: string) => void
}

type Props = {
  hostId: string
  /** SSH 会话只在行内显示虚影；本地终端才展开候选浮层。 */
  kind: TabKind
  settings: AppSettings
  homeDir?: string
  /** 提示来源：命令历史全局共享、路径按主机隔离、片段来自设置。 */
  historyEntries: () => readonly HistoryEntry[]
  pathEntries: (hostId: string) => readonly PathEntry[]
  onCommandCommitted: (line: string) => void
  onResize: (size: { cols: number; rows: number }) => void
  onRemoteClose: (reason: 'remote-closed' | 'local-closed' | 'connection-lost' | 'exit') => void
}

const NO_HINTS: CandidateSources = { seeds: [] }
const SNAPSHOT_QUIET_MS = 40

type SearchState = { open: boolean; query: string; found: boolean }

/** 浮层状态：只有多候选（candidateCount > 1）时才展开，候选与高亮直接取控制器快照。 */
type CompletionUi = { open: boolean; candidates: CandidateView[]; selectedIndex: number }

function sameCandidateViews(a: readonly CandidateView[], b: readonly CandidateView[]): boolean {
  if (a.length !== b.length) return false
  return a.every((view, index) => {
    const other = b[index]
    if (!other || view.text !== other.text || view.source !== other.source) return false
    if (view.ranges.length !== other.ranges.length) return false
    return view.ranges.every(
      (range, rangeIndex) => range[0] === other.ranges[rangeIndex]?.[0] && range[1] === other.ranges[rangeIndex]?.[1],
    )
  })
}

/** 粘贴策略：strip 只去掉末尾一个换行，避免复制来的文本自动执行。 */
function applyPastePolicy(text: string, policy: AppSettings['pasteNewline']): string {
  return policy === 'strip' ? text.replace(/\r?\n$/, '') : text
}

const TerminalView = forwardRef<TerminalHandle, Props>(function TerminalView(props, ref) {
  const hostRef = useRef<HTMLDivElement>(null)
  const shellRef = useRef<HTMLDivElement>(null)
  const bundleRef = useRef<TerminalBundle | undefined>(undefined)
  const portRef = useRef<MessagePort | undefined>(undefined)
  const controllerRef = useRef<HintsController | undefined>(undefined)
  const overlayRef = useRef<GhostOverlay | undefined>(undefined)
  const anchorRef = useRef<InputLineAnchor | null>(null)
  const snapshotTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const snapshotRafRef = useRef<number | undefined>(undefined)
  const afterParsedRef = useRef<(() => void) | undefined>(undefined)
  const sizeHandlers = useRef(props.onResize)
  sizeHandlers.current = props.onResize
  const closeHandlers = useRef(props.onRemoteClose)
  closeHandlers.current = props.onRemoteClose
  // 提示读取最新的设置/历史/路径来源；这些值随标签与会话变化，但控制器只创建一次。
  const latest = useRef(props)
  latest.current = props
  const [search, setSearch] = useState<SearchState>({ open: false, query: '', found: true })
  const [completion, setCompletion] = useState<CompletionUi>({ open: false, candidates: [], selectedIndex: 0 })

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const bundle = createTerminal(host, latest.current.settings)
    bundleRef.current = bundle
    const { term } = bundle

    const buildSources = (line: string): CandidateSources => {
      const current = latest.current
      try {
        const settings = current.settings
        const seeds = [
          ...historySeeds(current.historyEntries()),
          ...settings.snippets.map((text) => ({ text, source: 'snippet' as const, lastUsed: 0, useCount: 1 })),
        ]
        return {
          seeds,
          paths: pathCandidates({
            line,
            cursor: line.length,
            entries: current.pathEntries(current.hostId),
            homeDir: current.homeDir,
          }),
        }
      } catch {
        // 候选来源异常时静默降级：宁可没有提示，也不能影响终端。
        return NO_HINTS
      }
    }

    const inlineOnly = latest.current.kind === 'ssh'
    const controller = new HintsController({
      send: (data) => sendInput(data),
      sources: buildSources,
      enabled: latest.current.settings.hintsEnabled,
      acceptKey: latest.current.settings.acceptKey,
      candidateLimit: latest.current.settings.candidateLimit,
      inlineOnly,
    })
    controllerRef.current = controller
    const overlay = createGhostOverlay(host, term)
    overlayRef.current = overlay

    const cancelScheduledSnapshot = (): void => {
      if (snapshotTimerRef.current !== undefined) {
        clearTimeout(snapshotTimerRef.current)
        snapshotTimerRef.current = undefined
      }
      if (snapshotRafRef.current !== undefined) {
        cancelAnimationFrame(snapshotRafRef.current)
        snapshotRafRef.current = undefined
      }
    }

    const refreshAnchorFromScreen = (): void => {
      if (!inlineOnly || controller.needsTerminalSnapshot) return
      const line = controller.terminalAnchorLine
      if (line === null) return
      const frame = readTerminalLineFrame(term)
      if (!frame) return
      const next = captureInputAnchor(frame, line)
      if (next) anchorRef.current = next
    }

    const takeTerminalSnapshot = (revision: number): void => {
      if (!inlineOnly || !controller.needsTerminalSnapshot || controller.terminalRevision !== revision) return
      const frame = readTerminalLineFrame(term)
      const observed = frame && anchorRef.current ? readInputLine(frame, anchorRef.current) : null
      controller.syncTerminalSnapshot(observed, revision)
      if (!controller.needsTerminalSnapshot) refreshAnchorFromScreen()
    }

    const scheduleTerminalSnapshot = (): void => {
      if (!inlineOnly) return
      cancelScheduledSnapshot()
      const revision = controller.terminalRevision
      snapshotRafRef.current = requestAnimationFrame(() => {
        snapshotRafRef.current = undefined
        snapshotTimerRef.current = setTimeout(() => {
          snapshotTimerRef.current = undefined
          takeTerminalSnapshot(revision)
        }, SNAPSHOT_QUIET_MS)
      })
    }

    const afterTerminalParsed = (): void => {
      if (!inlineOnly) return
      if (term.buffer.active.type === 'alternate') {
        anchorRef.current = null
        cancelScheduledSnapshot()
        return
      }
      if (controller.needsTerminalSnapshot) scheduleTerminalSnapshot()
      else refreshAnchorFromScreen()
    }
    afterParsedRef.current = afterTerminalParsed

    const detachDisplay = controller.onDisplay((display) => {
      // 多候选展开浮层时虚影必须隐藏；SSH 不展开浮层，虚影由控制器直接给出。
      const open = !inlineOnly && display.candidateCount > 1
      overlay.setText(open ? null : display.ghostText)
      const views = open ? controller.candidates() : []
      const selectedIndex = open ? controller.selectedIndex : 0
      setCompletion((previous) => {
        if (
          previous.open === open &&
          previous.selectedIndex === selectedIndex &&
          sameCandidateViews(previous.candidates, views)
        ) {
          return previous
        }
        return { open, candidates: views, selectedIndex }
      })
    })
    const detachCommit = controller.onCommit((line) => latest.current.onCommandCommitted(line))

    const sendUserInput = (data: string): void => {
      const preLine = inlineOnly
        ? (controller.terminalAnchorLine ?? (controller.atFreshPrompt ? '' : null))
        : null
      const preFrame: TerminalLineFrame | null =
        inlineOnly && !anchorRef.current && preLine !== null ? readTerminalLineFrame(term) : null
      controller.input(data)
      if (inlineOnly) {
        cancelScheduledSnapshot()
        if (data.includes('\r') || data.includes('\n')) anchorRef.current = null
        if (controller.needsTerminalSnapshot && !anchorRef.current && preFrame && preLine !== null) {
          anchorRef.current = captureInputAnchor(preFrame, preLine)
        }
      }
      sendInput(data)
    }

    // Ctrl+C 双义：有选中复制并消费按键；无选中交给远端（中断）。
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true
      // Ctrl+F 打开缓冲区搜索，不发给远端。
      if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setSearch((current) => ({ ...current, open: true }))
        return false
      }
      // 提示层优先：Tab 接受、Esc 取消、候选可见时的 Enter 都由它决定是否拦截。
      if (controller.keydown(event)) {
        if (inlineOnly) {
          if (event.key === 'Enter') anchorRef.current = null
        }
        // 拦截后必须阻止浏览器默认行为（尤其 Tab 会把焦点移出终端，后续按键就发不到远端）。
        event.preventDefault()
        return false
      }
      if (event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === 'c' && term.hasSelection()) {
        void api.clipboard.write(term.getSelection())
        term.clearSelection()
        return false
      }
      if (event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === 'v') {
        // 浏览器默认粘贴会让 xterm 自己再发一遍剪贴板内容；拦掉默认行为，只留下面这条（能套粘贴策略的）通路。
        event.preventDefault()
        void api.clipboard.read().then((text) => {
          if (text) sendUserInput(applyPastePolicy(text, latest.current.settings.pasteNewline))
        })
        return false
      }
      return true
    })

    const dataSubscription = term.onData((data) => sendUserInput(data))
    const renderSubscription = term.onRender(() => overlay.refresh())
    const cursorSubscription = term.onCursorMove(() => overlay.refresh())
    const scrollSubscription = term.onScroll(() => overlay.refresh())

    const resizeObserver = new ResizeObserver(() => {
      // 只有尺寸真的会变才 fit：否则 fit 引起的布局变化会再次触发 observer，形成自旋。
      const proposed = bundle.propose()
      if (!proposed) return
      if (proposed.cols === term.cols && proposed.rows === term.rows) return
      bundle.fit()
      overlay.refresh()
      const size = { cols: term.cols, rows: term.rows }
      sizeHandlers.current(size)
      ;(window as unknown as { __termSize?: { cols: number; rows: number } }).__termSize = size
      const port = portRef.current
      if (port) port.postMessage({ t: 'resize', cols: size.cols, rows: size.rows })
    })
    resizeObserver.observe(host)

    return () => {
      resizeObserver.disconnect()
      dataSubscription.dispose()
      renderSubscription.dispose()
      cursorSubscription.dispose()
      scrollSubscription.dispose()
      detachDisplay()
      detachCommit()
      controller.dispose()
      cancelScheduledSnapshot()
      anchorRef.current = null
      afterParsedRef.current = undefined
      controllerRef.current = undefined
      overlay.dispose()
      overlayRef.current = undefined
      portRef.current?.close()
      portRef.current = undefined
      bundle.dispose()
      bundleRef.current = undefined
    }

    function sendInput(data: string): void {
      const port = portRef.current
      if (!port) {
        console.log('[term] input dropped: no port', data.length)
        return
      }
      const bytes = new TextEncoder().encode(data)
      // 不传 transfer list：渲染进程 → 主进程的 MessagePort 在转移 ArrayBuffer 时会静默丢消息，
      // 小输入用结构化克隆的开销可以忽略。
      port.postMessage({ t: 'input', data: bytes.buffer })
    }
  }, [])

  // 设置热生效：外观与回滚行数直接作用到已打开的标签，hints 开关/接受键同步给控制器。
  useEffect(() => {
    const bundle = bundleRef.current
    if (!bundle) return
    bundle.applySettings(props.settings)
    controllerRef.current?.setEnabled(props.settings.hintsEnabled)
    if (!props.settings.hintsEnabled) {
      anchorRef.current = null
      if (snapshotTimerRef.current !== undefined) {
        clearTimeout(snapshotTimerRef.current)
        snapshotTimerRef.current = undefined
      }
      if (snapshotRafRef.current !== undefined) {
        cancelAnimationFrame(snapshotRafRef.current)
        snapshotRafRef.current = undefined
      }
    }
    controllerRef.current?.setAcceptKey(props.settings.acceptKey as AcceptKey)
    controllerRef.current?.setCandidateLimit(props.settings.candidateLimit)
    const proposed = bundle.propose()
    if (proposed && (proposed.cols !== bundle.term.cols || proposed.rows !== bundle.term.rows)) {
      bundle.fit()
      overlayRef.current?.refresh()
      portRef.current?.postMessage({ t: 'resize', cols: bundle.term.cols, rows: bundle.term.rows })
    }
    // 调试钩子：e2e 用可见列/行变化证明字号等外观设置确实热生效。
    const debugSize = window as unknown as { __termSize?: { cols: number; rows: number } }
    debugSize.__termSize = { cols: bundle.term.cols, rows: bundle.term.rows }
  }, [props.settings])

  useImperativeHandle(ref, () => ({
    attach: (port) => {
      const previous = portRef.current
      if (previous) {
        previous.onmessage = null
        previous.close()
      }
      portRef.current = port
      const term = bundleRef.current?.term
      // 输出必须逐字节喂给终端，同时用流式解码器给提示层一份文本（UTF-8 可能跨批次）。
      const decoder = new TextDecoder('utf-8')
      port.onmessage = (event: MessageEvent<TerminalPortMessage>) => {
        const message = event.data
        if (message.t === 'output') {
          const bytes = new Uint8Array(message.data)
          term?.write(bytes, () => {
            controllerRef.current?.setAlternate(term?.buffer.active.type === 'alternate')
            overlayRef.current?.refresh()
            afterParsedRef.current?.()
          })
          controllerRef.current?.output(decoder.decode(bytes, { stream: true }))
          return
        }
        // 应用提示用主题里的语义色（31=--err 珊瑚红、33=--warn 琥珀）并带小型状态符号。
        if (message.t === 'error') {
          term?.writeln(`\r\n\x1b[31m✗ 连接失败：${message.code} ${message.message}\x1b[0m`)
          return
        }
        if (message.t === 'exit') {
          term?.writeln(`\r\n\x1b[33m⚠ 进程已退出（code=${message.code ?? 'null'}）\x1b[0m`)
          closeHandlers.current('exit')
          return
        }
        term?.writeln(`\r\n\x1b[33m⚠ 会话已关闭：${message.reason}\x1b[0m`)
        closeHandlers.current(message.reason)
      }
      port.start()
      // 调试钩子：自动化测试可以绕开键盘直接验证数据面。按接入顺序保留全部端口，多标签才能分别驱动。
      const debug = window as unknown as { __termPort?: MessagePort; __termPorts?: MessagePort[]; __term?: unknown }
      debug.__termPorts = [...(debug.__termPorts ?? []), port]
      debug.__termPort = port
      if (term) debug.__term = term
      const termSize = bundleRef.current?.term
      if (termSize) port.postMessage({ t: 'resize', cols: termSize.cols, rows: termSize.rows })
    },
    detach: () => {
      const port = portRef.current
      if (!port) return
      port.onmessage = null
      port.close()
      portRef.current = undefined
    },
    getSize: () => ({
      cols: bundleRef.current?.term.cols ?? 80,
      rows: bundleRef.current?.term.rows ?? 24,
    }),
    focus: () => {
      bundleRef.current?.term.focus()
    },
    writeNotice: (text) => {
      bundleRef.current?.term.writeln(text)
    },
  }))

  // 点击候选：走与 Tab 相同的接受路径，随后把焦点还给终端（mousedown 已阻止焦点被抢走）。
  const pickCompletion = (index: number): void => {
    const controller = controllerRef.current
    if (!controller) return
    controller.acceptCandidate(index)
    bundleRef.current?.term.focus()
  }

  const closeSearch = (): void => {
    bundleRef.current?.clearSearch()
    setSearch({ open: false, query: '', found: true })
    bundleRef.current?.term.focus()
  }

  const runSearch = (query: string, direction: 'next' | 'previous', target?: string): void => {
    const bundle = bundleRef.current
    if (!bundle) return
    const text = target ?? query
    const found = direction === 'next' ? bundle.searchNext(text) : bundle.searchPrevious(text)
    setSearch({ open: true, query: target ?? query, found: !text || found })
  }

  return (
    <div className="terminal-shell" ref={shellRef}>
      <div className="terminal-tools">
        {search.open ? (
          <div className="terminal-search">
            <input
              aria-label="搜索缓冲区"
              autoFocus
              value={search.query}
              placeholder="搜索缓冲区"
              onChange={(event) => {
                const query = event.target.value
                if (!query) {
                  bundleRef.current?.clearSearch()
                  setSearch({ open: true, query, found: true })
                  return
                }
                const found = bundleRef.current?.searchNext(query) ?? false
                setSearch({ open: true, query, found })
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  runSearch(search.query, event.shiftKey ? 'previous' : 'next')
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  closeSearch()
                }
              }}
            />
            <button type="button" onClick={() => runSearch(search.query, 'previous')}>
              上一个
            </button>
            <button type="button" onClick={() => runSearch(search.query, 'next')}>
              下一个
            </button>
            <button type="button" onClick={closeSearch}>
              关闭
            </button>
            {!search.found && <span className="terminal-search__empty">未找到</span>}
          </div>
        ) : (
          <button type="button" aria-label="打开缓冲区搜索" onClick={() => setSearch({ open: true, query: '', found: true })}>
            搜索
          </button>
        )}
        <button
          type="button"
          aria-label="清空缓冲区"
          onClick={() => {
            bundleRef.current?.clearSearch()
            bundleRef.current?.term.clear()
            setSearch({ open: false, query: '', found: true })
            bundleRef.current?.term.focus()
          }}
        >
          清屏
        </button>
      </div>
      <div className="terminal-host" ref={hostRef} />
      {/* 水印压在终端画布上、低于虚影/工具条/补全浮层（z-index 1）；每个 tab 一个，非活动层隐藏。 */}
      {props.settings.watermarkEnabled && <TerminalWatermark />}
      <CompletionPopover
        open={completion.open}
        candidates={completion.candidates}
        selectedIndex={completion.selectedIndex}
        term={bundleRef.current?.term ?? null}
        host={hostRef.current}
        shell={shellRef.current}
        layoutKey={`${props.settings.fontFamily}|${props.settings.fontSize}|${props.settings.lineHeight}`}
        acceptKey={props.settings.acceptKey}
        onPick={pickCompletion}
      />
    </div>
  )
})

export default TerminalView
