import type { ITheme } from '@xterm/xterm'
import type { AppSettings } from '../../../shared/ipc'
import { APP_WINDOW_BACKGROUND } from '../../../shared/theme'

/** 深色语义色与界面令牌同值：--err / --ok / --warn，成功/警告/错误输出与界面一致。 */
const ERR = '#e2837a'
const OK = '#6fcf9f'
const WARN = '#ddb16e'

/**
 * 应用主题对应的终端深/浅色板。red/green/yellow 在深浅两套中分别取对应应用主题的界面语义令牌
 * （--err / --ok / --warn），成功/警告/错误输出与界面一致。浅色其余 ANSI 也用同色相的更深值，
 * 让全部浅色 ANSI 在浅色画布上达到正文级可读（≥4.5:1）；bright* 保留各自 base 的色相并稍亮。
 * 光标用青绿（两套均等于对应应用主题的 --accent）。浅色文本选择用柔和冷蓝，当前行用冷色实色；
 * 深色对应值保持原样。终端背景必须始终等于 --bg-window，否则上下文栏与终端之间会出现分带。
 */
export const TERMINAL_THEMES: Record<AppSettings['theme'], ITheme> = {
  dark: {
    background: APP_WINDOW_BACKGROUND.dark,
    foreground: '#d8dce3',
    cursor: '#3fbf9a',
    cursorAccent: APP_WINDOW_BACKGROUND.dark,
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
    background: APP_WINDOW_BACKGROUND.light,
    foreground: '#1f2328',
    cursor: '#14735f',
    cursorAccent: APP_WINDOW_BACKGROUND.light,
    selectionBackground: '#cbdcee',
    black: '#1f2328',
    red: '#a84237',
    green: '#166f50',
    yellow: '#825410',
    blue: '#26587f',
    magenta: '#7a4489',
    cyan: '#17657a',
    white: '#5a6671',
    brightBlack: '#3f4c57',
    brightRed: '#b84f45',
    brightGreen: '#237a59',
    brightYellow: '#93651c',
    brightBlue: '#3a7098',
    brightMagenta: '#93569f',
    brightCyan: '#22788d',
    brightWhite: '#65727d',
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
 * 深色 rgba(255,255,255,.028) 叠在深色画布上 ≈ #12161b；
 * 浅色改用更清楚的冷色实色 #eaf0f5（与浅色画布、文本选择 #cbdcee 均可区分）。
 */
export const ACTIVE_LINE_BG: Record<AppSettings['theme'], string> = {
  dark: '#12161b',
  light: '#eaf0f5',
}
