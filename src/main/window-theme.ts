import type { BrowserWindow } from 'electron'
import type { AppTheme } from '../shared/ipc'

/** 设计 D7：窗口首帧前的底色，与渲染进程 `--bg-window` 同值，避免启动时闪白或闪黑。 */
const WINDOW_BACKGROUND: Record<AppTheme, string> = {
  dark: '#0b0f14',
  light: '#f7f8fa',
}

let activeTheme: AppTheme = 'dark'

export function windowBackground(theme: AppTheme): string {
  return WINDOW_BACKGROUND[theme]
}

/** 主进程持有的最新应用主题：建窗、preload 首帧与运行中切换都从这里取。 */
export function currentWindowTheme(): AppTheme {
  return activeTheme
}

/** 主题变化时先记下来，再让已存在的主窗口原生底色跟上。 */
export function applyWindowTheme(window: BrowserWindow | undefined, theme: AppTheme): void {
  activeTheme = theme
  if (!window || window.isDestroyed()) return
  window.setBackgroundColor(windowBackground(theme))
}
