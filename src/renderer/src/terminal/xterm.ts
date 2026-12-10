import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal, type ITheme } from '@xterm/xterm'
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
  const applySettings = (next: AppSettings): void => {
    current = next
    term.options.fontFamily = next.fontFamily
    term.options.fontSize = next.fontSize
    term.options.lineHeight = next.lineHeight
    term.options.cursorStyle = next.cursorStyle
    term.options.scrollback = next.scrollback
    // 用 current + searching 重取主题：搜索中改字体/主题不能把黄色冲掉。
    applyTheme()
  }
  applySettings(settings)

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
    dispose: () => term.dispose(),
  }
}
