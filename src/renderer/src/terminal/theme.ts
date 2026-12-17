import type { ITheme } from '@xterm/xterm'
import type { AppSettings } from '../../../shared/ipc'

/** 深色语义色与界面令牌同值：--err / --ok / --warn，成功/警告/错误输出与界面一致。 */
const ERR = '#e2837a'
const OK = '#6fcf9f'
const WARN = '#ddb16e'

/**
 * 应用主题对应的终端深/浅色板。深色 red/green/yellow 取界面语义令牌；浅色底上同样三色直接沿用会只有
 * 约 2:1 对比，改用同色相的更深变体（在 #f7f8fa 上 ≥4:1）。其余 ANSI 色取低饱和克制色，
 * bright* 是各自 base 的稍亮变体。光标用青绿（深色取强调色，浅色取对比足够的深青绿）。
 * 深色背景必须保持 --bg-window #0b0f14，否则上下文栏与终端之间会出现分带。
 */
export const TERMINAL_THEMES: Record<AppSettings['theme'], ITheme> = {
  dark: {
    background: '#0b0f14',
    foreground: '#d8dce3',
    cursor: '#3fbf9a',
    cursorAccent: '#0b0f14',
    selectionBackground: '#2a3a52',
    black: '#3a4350',
    red: ERR,
    green: OK,
    yellow: WARN,
    blue: '#7fa6c9',
    magenta: '#b69bc9',
    cyan: '#7fc0da',
    white: '#b9c5d1',
    brightBlack: '#6a7784',
    brightRed: '#f0a39b',
    brightGreen: '#93e2bd',
    brightYellow: '#eccb90',
    brightBlue: '#a3c4e0',
    brightMagenta: '#cfb9df',
    brightCyan: '#a6dbee',
    brightWhite: '#e4ecf2',
  },
  light: {
    background: '#f7f8fa',
    foreground: '#1f2328',
    cursor: '#23866f',
    cursorAccent: '#f7f8fa',
    selectionBackground: '#cfe0ff',
    black: '#1f2328',
    red: '#c0524a',
    green: '#1f8a63',
    yellow: '#946616',
    blue: '#5f86a8',
    magenta: '#927aa5',
    cyan: '#4f8ea6',
    white: '#6a7784',
    brightBlack: '#4d5763',
    brightRed: '#d46a60',
    brightGreen: '#2f9f74',
    brightYellow: '#a97a26',
    brightBlue: '#83a7c5',
    brightMagenta: '#b29bbf',
    brightCyan: '#7fb6c9',
    brightWhite: '#8b97a5',
  },
}

/**
 * 搜索期的选区样式。当前命中只能通过选区色上色（addon 装饰会被选区盖住），
 * 黄底必须同时压深文字，否则浅灰文字对比度不足。selectionInactiveBackground
 * 默认跟随 selectionBackground，焦点在搜索框、终端失焦时同样是黄色。
 */
export const SEARCH_SELECTION: ITheme = {
  selectionBackground: '#ffd400',
  selectionForeground: '#111318',
}

/** 搜索期只覆盖选区色，色板、光标与背景保持不变。 */
export const themeFor = (theme: AppSettings['theme'], searching: boolean): ITheme =>
  searching ? { ...TERMINAL_THEMES[theme], ...SEARCH_SELECTION } : TERMINAL_THEMES[theme]

/**
 * 当前输入行的整行底色。xterm 6 的 decoration 只接受 #RRGGBB，不能写 rgba，
 * 所以把设计稿的半透明叠层预乘成终端底色上的实色：
 * 深色 rgba(255,255,255,.028) 叠在 #0b0f14 上 ≈ #12161b；
 * 浅色 rgba(0,0,0,.028) 叠在 #f7f8fa 上 ≈ #f0f1f3。
 */
export const ACTIVE_LINE_BG: Record<AppSettings['theme'], string> = {
  dark: '#12161b',
  light: '#f0f1f3',
}
