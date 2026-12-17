import type { AppTheme } from './ipc'

/**
 * 应用画布底色：主进程窗口底色与终端深浅背景共用这一份实值。
 * CSS 无法 import TS，`tokens.css` 的 `--bg-window` 保留同值字面量并注明同步来源。
 */
export const APP_WINDOW_BACKGROUND: Record<AppTheme, string> = {
  dark: '#0b0f14',
  light: '#f7f8fa',
}
