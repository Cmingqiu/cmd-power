import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { Terminal } from '@xterm/xterm'
import type { CandidateSource } from '../hints/candidates'
import type { CandidateView } from '../hints/controller'
import type { AcceptKey } from '../hints/decide-key'

/**
 * 候选浮层：只负责把 controller.candidates() 画出来并上报点击，不持有候选状态、不接管焦点。
 * 位置由 xterm 的当前光标行与单元格尺寸算出，锚在输入行上方；终端滚动/缩放/重排后重算，光标离开视口就隐藏。
 */
type Props = {
  open: boolean
  candidates: CandidateView[]
  selectedIndex: number
  term: Terminal | null
  /** .terminal-host：用来量 .xterm-screen。 */
  host: HTMLElement | null
  /** .terminal-shell：浮层的绝对定位包含块。 */
  shell: HTMLElement | null
  /** 字体/字号/行高变化后必须重新测量单元格与锚点。 */
  layoutKey: string
  /** 接受键配置：'off' 时浮层里 Tab 不接受，底部也不显示 Tab 图例。 */
  acceptKey: AcceptKey
  onPick: (index: number) => void
}

type CompletionAnchor = {
  left: number
  width: number
  maxHeight: number
  /** 输入行上方放得下时贴底对齐（bottom）；上方空间不足时翻到输入行下方（top）。 */
  bottom: number | null
  top: number | null
}

type TerminalInternals = {
  _core?: {
    _renderService?: {
      dimensions?: { css?: { cell?: { width?: number; height?: number } } }
    }
  }
}

const MAX_WIDTH = 486
const SIDE_INSET = 8
const GAP = 6
const EDGE = 4
const MIN_HEIGHT = 44
const FOOTER_MIN_HEIGHT = 88

const SOURCE_LABELS: Record<CandidateSource, string> = {
  history: '历史',
  path: '路径',
  snippet: '片段',
}

function readCellSize(term: Terminal, screen: DOMRect): { width: number; height: number } | null {
  // 与 ghost-overlay 一致：优先读 xterm 渲染服务量出的真实单元格，拿不到时退回屏幕尺寸 / 行列数。
  const cell = (term as unknown as TerminalInternals)._core?._renderService?.dimensions?.css?.cell
  if (typeof cell?.width === 'number' && Number.isFinite(cell.width) && cell.width > 0) {
    return { width: cell.width, height: typeof cell.height === 'number' ? cell.height : 0 }
  }
  if (term.cols <= 0 || term.rows <= 0) return null
  return { width: screen.width / term.cols, height: screen.height / term.rows }
}

function measureAnchor(term: Terminal, host: HTMLElement, shell: HTMLElement): CompletionAnchor | null {
  const screen = host.querySelector('.xterm-screen')
  if (!(screen instanceof HTMLElement)) return null
  const screenRect = screen.getBoundingClientRect()
  const shellRect = shell.getBoundingClientRect()
  if (screenRect.width <= 0 || screenRect.height <= 0 || shellRect.height <= 0) return null
  const cell = readCellSize(term, screenRect)
  if (!cell || cell.height <= 0) return null

  const buffer = term.buffer.active
  // cursorY 相对 baseY；视口滚离底部后要加上滚过的行数才是屏幕行，滚出视口就不画。
  const row = buffer.cursorY + buffer.baseY - buffer.viewportY
  if (row < 0 || row >= term.rows) return null

  const screenTop = screenRect.top - shellRect.top
  const screenLeft = screenRect.left - shellRect.left
  const width = Math.min(MAX_WIDTH, Math.floor(screenRect.width - SIDE_INSET * 2))
  if (width <= 0) return null
  const left = Math.round(screenLeft + SIDE_INSET)

  // 输入行顶部相对 shell 的位置；优先贴在输入行上方 GAP 处，绝不覆盖输入行。
  const inputTop = screenTop + row * cell.height
  const aboveBottom = inputTop - GAP
  const aboveHeight = Math.floor(aboveBottom - (screenTop + EDGE))
  if (aboveHeight >= MIN_HEIGHT) {
    return { left, width, maxHeight: aboveHeight, bottom: Math.round(shellRect.height - aboveBottom), top: null }
  }
  // 输入行贴近终端顶部（例如刚打开终端就在第一行输入）时上方放不下：翻到输入行下方，仍不遮挡输入行。
  const belowTop = inputTop + cell.height + GAP
  const belowHeight = Math.floor(screenTop + screenRect.height - (belowTop + EDGE))
  if (belowHeight < MIN_HEIGHT) return null
  return { left, width, maxHeight: belowHeight, bottom: null, top: Math.round(belowTop) }
}

function sameAnchor(a: CompletionAnchor | null, b: CompletionAnchor | null): boolean {
  if (a === null || b === null) return a === b
  return (
    a.left === b.left &&
    a.bottom === b.bottom &&
    a.top === b.top &&
    a.width === b.width &&
    a.maxHeight === b.maxHeight
  )
}

/** 把候选文本按命中区间切成普通文本与高亮片段；区间已由 candidates.matchRanges 保证有序、不越界。 */
function renderCandidateText(candidate: CandidateView): ReactNode[] {
  const { text, ranges } = candidate
  const parts: ReactNode[] = []
  let cursor = 0
  for (const [rawStart, rawEnd] of ranges) {
    const start = Math.max(rawStart, cursor)
    const end = Math.min(rawEnd, text.length)
    if (end <= start) continue
    if (start > cursor) parts.push(text.slice(cursor, start))
    parts.push(
      <mark key={start} className="completion-popover__match">
        {text.slice(start, end)}
      </mark>,
    )
    cursor = end
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return parts
}

export default function CompletionPopover({
  open,
  candidates,
  selectedIndex,
  term,
  host,
  shell,
  layoutKey,
  acceptKey,
  onPick,
}: Props) {
  const [anchor, setAnchor] = useState<CompletionAnchor | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    // 关闭时留着旧 anchor 无妨（渲染条件是 open），重新打开时在布局阶段先量再画，不会闪到旧位置。
    if (!open || !term || !host || !shell) return
    const update = (): void => {
      const next = measureAnchor(term, host, shell)
      setAnchor((previous) => (sameAnchor(previous, next) ? previous : next))
    }
    update()
    const disposables = [
      term.onRender(update),
      term.onScroll(update),
      term.onCursorMove(update),
      term.onResize(update),
    ]
    const observer = new ResizeObserver(update)
    observer.observe(host)
    observer.observe(shell)
    window.addEventListener('resize', update)
    return () => {
      for (const disposable of disposables) disposable.dispose()
      observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [open, term, host, shell, layoutKey])

  // 键盘移动高亮时，让当前项始终留在列表的滚动视口里。
  useEffect(() => {
    if (!open) return
    const list = listRef.current
    const item = list?.children[selectedIndex]
    if (!list || !(item instanceof HTMLElement)) return
    const listRect = list.getBoundingClientRect()
    const itemRect = item.getBoundingClientRect()
    if (itemRect.top < listRect.top) list.scrollTop -= listRect.top - itemRect.top
    else if (itemRect.bottom > listRect.bottom) list.scrollTop += itemRect.bottom - listRect.bottom
  }, [open, selectedIndex, candidates.length])

  if (!open || candidates.length === 0 || !anchor) return null

  const style: CSSProperties = {
    left: anchor.left,
    width: anchor.width,
    maxHeight: anchor.maxHeight,
    ...(anchor.bottom !== null ? { bottom: anchor.bottom } : { top: anchor.top ?? 0 }),
  }

  return (
    <div className="completion-popover" data-testid="completion-popover" role="listbox" aria-label="补全候选" style={style}>
      <div className="completion-popover__list" ref={listRef}>
        {candidates.map((candidate, index) => {
          const selected = index === selectedIndex
          return (
            <div
              key={`${candidate.source}:${candidate.text}`}
              className={`completion-popover__row${selected ? ' is-selected' : ''}`}
              data-testid={`completion-item-${index}`}
              data-source={candidate.source}
              role="option"
              aria-selected={selected}
              // mousedown 阻止默认行为：点候选不把焦点从 xterm 的隐藏 textarea 抢走。
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onPick(index)}
            >
              <span className="completion-popover__text">{renderCandidateText(candidate)}</span>
              <span className="completion-popover__source">{SOURCE_LABELS[candidate.source]}</span>
            </div>
          )
        })}
      </div>
      {anchor.maxHeight >= FOOTER_MIN_HEIGHT && (
        <div className="completion-popover__foot" aria-hidden="true">
          <span>
            <span className="completion-popover__kbd">↑↓</span>选择
          </span>
          {acceptKey !== 'off' && (
            <span>
              <span className="completion-popover__kbd">Tab</span>接受
            </span>
          )}
          <span>
            <span className="completion-popover__kbd">Esc</span>关闭
          </span>
        </div>
      )}
    </div>
  )
}
