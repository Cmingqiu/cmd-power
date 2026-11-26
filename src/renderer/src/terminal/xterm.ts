import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'

const THEME = {
  background: '#111318',
  foreground: '#d8dce3',
  cursor: '#5ea1ff',
  selectionBackground: '#2a3a52',
}

export type TerminalBundle = {
  term: Terminal
  fit: () => void
  /** 计算出若能 fit 将得到的尺寸，用于避免「fit → 布局变化 → 再 fit」的循环。 */
  propose: () => { cols: number; rows: number } | undefined
  dispose: () => void
}

export function createTerminal(host: HTMLElement): TerminalBundle {
  const term = new Terminal({
    fontFamily: 'Cascadia Mono, Consolas, monospace',
    fontSize: 13,
    lineHeight: 1.2,
    cursorBlink: true,
    scrollback: 5000,
    allowProposedApi: true,
    theme: THEME,
  })

  const fitAddon = new FitAddon()
  term.loadAddon(fitAddon)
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

  return {
    term,
    fit: () => fitAddon.fit(),
    propose: () => {
      const dimensions = fitAddon.proposeDimensions()
      if (!dimensions || !Number.isFinite(dimensions.cols) || !Number.isFinite(dimensions.rows)) return undefined
      return { cols: Math.max(1, dimensions.cols), rows: Math.max(1, dimensions.rows) }
    },
    dispose: () => term.dispose(),
  }
}
