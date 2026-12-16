import type { Terminal } from '@xterm/xterm'

/**
 * 行内虚影文本的渲染层：绝对定位的 DOM 覆盖层，不参与 xterm 的渲染管线。
 * xterm 6 没有「画不属于远端输出的文字」的公开 API（write 会真的改动缓冲），所以只能自己量单元格。
 */
export type GhostOverlay = {
  setText: (text: string | null) => void
  /** 光标移动/滚动/缩放后重算位置；字体或字号变化时重新测量。 */
  refresh: () => void
  dispose: () => void
}

type CellSize = { width: number; height: number }

type TerminalInternals = {
  _core?: {
    _renderService?: {
      dimensions?: { css?: { cell?: { width?: number; height?: number } } }
    }
  }
}

export function createGhostOverlay(host: HTMLElement, term: Terminal): GhostOverlay {
  const element = document.createElement('div')
  element.className = 'hint-ghost'
  element.setAttribute('aria-hidden', 'true')
  host.appendChild(element)

  // 测量用的隐藏节点：与终端同字体，按真实字符宽度截断（CJK 宽度交给浏览器量）。
  const measurer = document.createElement('span')
  measurer.className = 'hint-ghost__measure'
  host.appendChild(measurer)

  let text: string | null = null
  let disposed = false

  const readCellSize = (): CellSize | null => {
    const internals = term as unknown as TerminalInternals
    const cell = internals._core?._renderService?.dimensions?.css?.cell
    const width = cell?.width
    if (typeof width === 'number' && Number.isFinite(width) && width > 0) {
      return { width, height: typeof cell?.height === 'number' ? cell.height : 0 }
    }
    // 退回自测量：10 个等宽字符的宽度取平均；行高按字号 × lineHeight。
    measurer.textContent = 'W'.repeat(10)
    const measured = measurer.getBoundingClientRect().width / 10
    measurer.textContent = ''
    const fontSize = term.options.fontSize ?? 13
    const lineHeight = term.options.lineHeight ?? 1.2
    if (!Number.isFinite(measured) || measured <= 0) return null
    return { width: measured, height: fontSize * lineHeight }
  }

  const applyFont = (): void => {
    measurer.style.fontFamily = term.options.fontFamily ?? 'monospace'
    measurer.style.fontSize = `${term.options.fontSize ?? 13}px`
    measurer.style.lineHeight = String(term.options.lineHeight ?? 1.2)
    element.style.fontFamily = measurer.style.fontFamily
    element.style.fontSize = measurer.style.fontSize
    element.style.lineHeight = measurer.style.lineHeight
  }

  const offsetOf = (): { left: number; top: number } => {
    const screen = host.querySelector('.xterm-screen')
    const hostRect = host.getBoundingClientRect()
    if (screen instanceof HTMLElement) {
      const rect = screen.getBoundingClientRect()
      return { left: rect.left - hostRect.left, top: rect.top - hostRect.top }
    }
    return { left: 0, top: 0 }
  }

  const truncate = (value: string, availableWidth: number): string => {
    if (availableWidth <= 0) return ''
    measurer.textContent = value
    if (measurer.getBoundingClientRect().width <= availableWidth) {
      measurer.textContent = ''
      return value
    }
    let candidate = value
    while (candidate.length > 1) {
      candidate = candidate.slice(0, -1)
      measurer.textContent = candidate
      if (measurer.getBoundingClientRect().width <= availableWidth) break
    }
    measurer.textContent = ''
    return candidate
  }

  const render = (): void => {
    if (disposed) return
    if (!text) {
      element.style.display = 'none'
      return
    }
    applyFont()
    const cell = readCellSize()
    if (!cell || cell.height <= 0) {
      element.style.display = 'none'
      return
    }
    // 用单元格高度做行高（与 xterm DOM 行、字形在单元格内垂直居中的度量一致）；
    // 用无单位的 lineHeight 倍数会把行框缩到字号×倍数，文字就会比终端输入行偏上。
    element.style.lineHeight = `${cell.height}px`
    const buffer = term.buffer.active
    // cursorY 相对 baseY（视口底部）；视口往历史滚动后要加上滚过的行数才是屏幕行。
    const row = buffer.cursorY + buffer.baseY - buffer.viewportY
    if (row < 0 || row >= term.rows) {
      element.style.display = 'none'
      return
    }
    const offset = offsetOf()
    const available = (term.cols - buffer.cursorX) * cell.width
    const visible = truncate(text, available)
    if (!visible) {
      element.style.display = 'none'
      return
    }
    element.textContent = visible
    element.style.display = 'block'
    element.style.left = `${offset.left + buffer.cursorX * cell.width}px`
    element.style.top = `${offset.top + row * cell.height}px`
  }

  return {
    setText: (next) => {
      text = next && next.length > 0 ? next : null
      render()
    },
    refresh: () => {
      render()
    },
    dispose: () => {
      disposed = true
      element.remove()
      measurer.remove()
    },
  }
}
