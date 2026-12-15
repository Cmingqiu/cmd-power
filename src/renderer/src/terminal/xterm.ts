import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal, type IDecoration, type IMarker, type ITheme } from '@xterm/xterm'
import type { AppSettings } from '../../../shared/ipc'
import '@xterm/xterm/css/xterm.css'

const THEMES: Record<AppSettings['theme'], ITheme> = {
  dark: {
    // 终端表面用设计令牌 --bg-window（与上下文栏、宿主留白同一底色，不出现分带）。
    background: '#0b0f14',
    foreground: '#d8dce3',
    cursor: '#5ea1ff',
    selectionBackground: '#2a3a52',
  },
  light: {
    background: '#f7f8fa',
    foreground: '#1f2328',
    cursor: '#2563eb',
    selectionBackground: '#cfe0ff',
  },
}

/**
 * 搜索期的选区样式。当前命中只能通过选区色上色（addon 装饰会被选区盖住），
 * 黄底必须同时压深文字，否则浅灰文字对比度不足。selectionInactiveBackground
 * 默认跟随 selectionBackground，焦点在搜索框、终端失焦时同样是黄色。
 */
const SEARCH_SELECTION: ITheme = {
  selectionBackground: '#ffd400',
  selectionForeground: '#111318',
}

const themeFor = (theme: AppSettings['theme'], searching: boolean): ITheme =>
  searching ? { ...THEMES[theme], ...SEARCH_SELECTION } : THEMES[theme]

/**
 * 当前输入行的整行底色。xterm 6 的 decoration 只接受 #RRGGBB，不能写 rgba，
 * 所以把设计稿的半透明叠层预乘成终端底色上的实色：
 * 深色 rgba(255,255,255,.028) 叠在 #0b0f14 上 ≈ #12161b；
 * 浅色 rgba(0,0,0,.028) 叠在 #f7f8fa 上 ≈ #f0f1f3。
 */
const ACTIVE_LINE_BG: Record<AppSettings['theme'], string> = {
  dark: '#12161b',
  light: '#f0f1f3',
}

export type TerminalBundle = {
  term: Terminal
  fit: () => void
  /** 计算出若能 fit 将得到的尺寸，用于避免「fit → 布局变化 → 再 fit」的循环。 */
  propose: () => { cols: number; rows: number } | undefined
  /** 字体/字号/行高/光标/主题/回滚行数热生效。 */
  applySettings: (settings: AppSettings) => void
  searchNext: (query: string) => boolean
  searchPrevious: (query: string) => boolean
  clearSearch: () => void
  /**
   * 当前输入行整行高亮（decoration 跟随光标行）。默认开启；仅 normal buffer 且终端
   * 聚焦时显示，失焦、切到 alternate buffer 时自动隐藏，重新满足条件后恢复。
   */
  setActiveLineHighlight: (enabled: boolean) => void
  dispose: () => void
}

export function createTerminal(host: HTMLElement, settings: AppSettings): TerminalBundle {
  const term = new Terminal({
    fontFamily: settings.fontFamily,
    fontSize: settings.fontSize,
    lineHeight: settings.lineHeight,
    cursorStyle: settings.cursorStyle,
    cursorBlink: true,
    scrollback: settings.scrollback,
    allowProposedApi: true,
    theme: THEMES[settings.theme],
  })

  const fitAddon = new FitAddon()
  const searchAddon = new SearchAddon()
  term.loadAddon(fitAddon)
  term.loadAddon(searchAddon)
  term.loadAddon(new Unicode11Addon())
  term.unicode.activeVersion = '11'
  term.open(host)
  const noWebgl = new URLSearchParams(window.location.search).get('noWebgl') === '1'
  if (!noWebgl) {
    try {
      term.loadAddon(new WebglAddon())
    } catch {
      // WebGL 不可用时 xterm 自动退回 DOM 渲染，不影响功能。
    }
  }
  fitAddon.fit()

  let current = settings
  let searching = false
  const applyTheme = (): void => {
    term.options.theme = themeFor(current.theme, searching)
  }
  const setSearching = (next: boolean): void => {
    if (searching === next) return
    searching = next
    applyTheme()
  }
  // —— 当前输入行高亮 ——
  // 只保留一个 marker + decoration：marker 锚在光标所在行，decoration 是整行、bottom 层的实色底
  // （选区会盖在它上面，不影响选择与复制）。光标换行、提示符重绘、缩放、切主题后重新锚定。
  let highlightEnabled = true
  let focused = false
  let disposed = false
  let highlight: { marker: IMarker; decoration: IDecoration; key: string } | undefined

  const clearActiveLine = (): void => {
    const active = highlight
    highlight = undefined
    if (!active) return
    // 先释放 decoration 再释放 marker；两者任一被外部回收都不会留下另一份。
    active.decoration.dispose()
    active.marker.dispose()
  }

  // 高频事件（光标移动/换行/输出）合并到帧末：一次多行输出只在最终光标行锚一次，
  // 不为一串中间光标位置反复建/拆 marker 与 decoration。
  let highlightFrame: number | undefined
  const scheduleActiveLine = (): void => {
    if (highlightFrame !== undefined) return
    highlightFrame = requestAnimationFrame(() => {
      highlightFrame = undefined
      refreshActiveLine()
    })
  }

  const refreshActiveLine = (): void => {
    if (disposed) return
    const buffer = term.buffer.active
    // normal buffer 之外（alternate buffer）不显示；失焦或关闭时移除。
    if (!highlightEnabled || !focused || buffer.type !== 'normal') {
      clearActiveLine()
      return
    }
    // 同一行且列数/主题未变时复用 marker：水平输入只移动 cursorX，不需要重建。
    const key = `${buffer.baseY + buffer.cursorY}:${term.cols}:${current.theme}`
    if (highlight && !highlight.marker.isDisposed && highlight.key === key) return
    clearActiveLine()
    // registerMarker(0) 锚在当前光标行（只作用于 normal buffer；alternate buffer 已提前返回）。
    const marker = term.registerMarker(0)
    if (!marker) return
    const decoration = term.registerDecoration({
      marker,
      x: 0,
      width: term.cols,
      height: 1,
      layer: 'bottom',
      backgroundColor: ACTIVE_LINE_BG[current.theme],
    })
    if (!decoration) {
      marker.dispose()
      return
    }
    highlight = { marker, decoration, key }
    // 回滚裁剪/清屏/重置会回收 marker 或 decoration（reset 只回收 decoration）；
    // 不在 xterm 的回调里重入，等当前解析结束再锚到光标行。
    const onGone = (): void => {
      if (highlight?.marker !== marker) return
      highlight = undefined
      // marker 还活着（reset 只回收 decoration）时一并释放，避免留下悬挂 marker。
      if (!marker.isDisposed) marker.dispose()
      queueMicrotask(refreshActiveLine)
    }
    marker.onDispose(onGone)
    decoration.onDispose(onGone)
  }

  const applySettings = (next: AppSettings): void => {
    current = next
    term.options.fontFamily = next.fontFamily
    term.options.fontSize = next.fontSize
    term.options.lineHeight = next.lineHeight
    term.options.cursorStyle = next.cursorStyle
    term.options.scrollback = next.scrollback
    // 用 current + searching 重取主题：搜索中改字体/主题不能把黄色冲掉。
    applyTheme()
    // 主题决定高亮实色；字号/行高可能触发重排，都要让高亮重新对齐光标行。
    refreshActiveLine()
  }
  applySettings(settings)

  // 焦点以 textarea 为准；窗口失焦时 textarea 的 blur 不一定触发，另听 window 的 blur/focus。
  const textarea = term.textarea
  const isTextareaFocused = (): boolean => textarea !== undefined && document.activeElement === textarea
  const onTermFocus = (): void => {
    focused = true
    refreshActiveLine()
  }
  const onTermBlur = (): void => {
    focused = false
    refreshActiveLine()
  }
  const onWindowBlur = (): void => {
    focused = false
    refreshActiveLine()
  }
  const onWindowFocus = (): void => {
    focused = isTextareaFocused()
    refreshActiveLine()
  }
  textarea?.addEventListener('focus', onTermFocus)
  textarea?.addEventListener('blur', onTermBlur)
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('focus', onWindowFocus)

  const highlightSubscriptions = [
    term.onCursorMove(scheduleActiveLine),
    term.onLineFeed(scheduleActiveLine),
    term.onWriteParsed(scheduleActiveLine),
    term.onResize(refreshActiveLine),
    term.buffer.onBufferChange(refreshActiveLine),
  ]
  focused = isTextareaFocused()
  refreshActiveLine()

  return {
    term,
    fit: () => fitAddon.fit(),
    propose: () => {
      const dimensions = fitAddon.proposeDimensions()
      if (!dimensions || !Number.isFinite(dimensions.cols) || !Number.isFinite(dimensions.rows)) return undefined
      return { cols: Math.max(1, dimensions.cols), rows: Math.max(1, dimensions.rows) }
    },
    applySettings,
    searchNext: (query) => {
      if (!query) return false
      setSearching(true)
      return searchAddon.findNext(query, { caseSensitive: false })
    },
    searchPrevious: (query) => {
      if (!query) return false
      setSearching(true)
      return searchAddon.findPrevious(query, { caseSensitive: false })
    },
    clearSearch: () => {
      searchAddon.clearDecorations()
      // 搜索结束把命中处的选中一起清掉，避免留一块黄色残块。
      term.clearSelection()
      setSearching(false)
    },
    setActiveLineHighlight: (enabled) => {
      if (highlightEnabled === enabled) return
      highlightEnabled = enabled
      refreshActiveLine()
    },
    dispose: () => {
      disposed = true
      if (highlightFrame !== undefined) {
        cancelAnimationFrame(highlightFrame)
        highlightFrame = undefined
      }
      // 先清 marker/decoration 再销毁 xterm，不依赖 xterm 内部的回收顺序。
      clearActiveLine()
      for (const subscription of highlightSubscriptions) subscription.dispose()
      textarea?.removeEventListener('focus', onTermFocus)
      textarea?.removeEventListener('blur', onTermBlur)
      window.removeEventListener('blur', onWindowBlur)
      window.removeEventListener('focus', onWindowFocus)
      term.dispose()
    },
  }
}
