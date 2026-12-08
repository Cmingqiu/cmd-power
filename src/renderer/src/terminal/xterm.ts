import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal, type ITheme } from '@xterm/xterm'
import type { AppSettings } from '../../../shared/ipc'
import '@xterm/xterm/css/xterm.css'

const THEMES: Record<AppSettings['theme'], ITheme> = {
  dark: {
    background: '#111318',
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

  const applySettings = (next: AppSettings): void => {
    term.options.fontFamily = next.fontFamily
    term.options.fontSize = next.fontSize
    term.options.lineHeight = next.lineHeight
    term.options.cursorStyle = next.cursorStyle
    term.options.scrollback = next.scrollback
    term.options.theme = THEMES[next.theme]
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
    searchNext: (query) => (query ? searchAddon.findNext(query, { caseSensitive: false }) : false),
    searchPrevious: (query) => (query ? searchAddon.findPrevious(query, { caseSensitive: false }) : false),
    clearSearch: () => searchAddon.clearDecorations(),
    dispose: () => term.dispose(),
  }
}
