import { join } from 'node:path'
import { app,BrowserWindow, ipcMain } from 'electron'
import { IPC, type IpcResult, type WindowMaximizedEvent } from '../shared/ipc'
import { currentWindowTheme, windowBackground } from './window-theme'

/**
 * 任务栏与 Alt+Tab 用的窗口图标。打包态不带 icon 时 Windows 取的是 exe 内嵌图标（构建期已注入），
 * 只有开发态跑在 electron.exe 上，不显式指定就会显示 Electron 的原子图标。
 */
const WINDOW_ICON = join(__dirname, '../../build/icon-256.png')

type MainWindowOptions = {
  /** preload 绝对路径由入口按 `__dirname` 计算。 */
  preload: string
  /** 页面加载策略（开发 URL / 生产文件）由入口决定，窗口模块只管窗口本身。 */
  load: (window: BrowserWindow) => void
}

/** 无边框主窗口：最大化状态变化主动推给渲染进程，自绘三键才有可同步的状态。 */
export function createMainWindow({ preload, load }: MainWindowOptions): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: 'cmdpower',
    backgroundColor: windowBackground(currentWindowTheme()),
    icon: WINDOW_ICON,
    autoHideMenuBar: true,
    // Windows / Linux 直接去掉系统边框；macOS 用 hidden 隐藏标题文字，保留系统窗口手势。
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hidden' as const } : { frame: false }),
    webPreferences: {
      preload,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })
  window.once("ready-to-show", () => {
    if (app.isPackaged) window.show();
    else window.showInactive();
  });

  const pushMaximized = (): void => {
    if (window.isDestroyed() || window.webContents.isDestroyed()) return
    const state: WindowMaximizedEvent = { maximized: window.isMaximized() }
    window.webContents.send(IPC.windowMaximized, state)
  }
  // 最大化、还原与「从最小化恢复」都会改变标题栏语义；系统手势 / Aero Snap 走同一组事件。
  window.on('maximize', pushMaximized)
  window.on('unmaximize', pushMaximized)
  window.on('restore', pushMaximized)

  load(window)
  return window
}

function ok<T>(value: T): IpcResult<T> {
  return { ok: true, value }
}

function failure(code: string, message: string): IpcResult<never> {
  return { ok: false, code, message }
}

const NO_WINDOW = failure('E_NO_WINDOW', '窗口不存在')

/**
 * 窗口三键：只操作发起调用的窗口，返回 `IpcResult` 与其余 IPC 一致。
 * 通道全局注册一次，窗口重建（macOS activate）后闭包仍然有效。
 */
export function registerWindowIpc(): () => void {
  const windowOf = (event: Electron.IpcMainInvokeEvent): BrowserWindow | null =>
    BrowserWindow.fromWebContents(event.sender)

  // preload 在页面脚本之前同步询问首帧主题；纯读值，不返回任何能力。
  const onStartupTheme = (event: Electron.IpcMainEvent): void => {
    event.returnValue = currentWindowTheme()
  }
  ipcMain.on(IPC.startupTheme, onStartupTheme)

  ipcMain.handle(IPC.windowMinimize, (event): IpcResult<null> => {
    const window = windowOf(event)
    if (!window) return NO_WINDOW
    window.minimize()
    return ok(null)
  })

  ipcMain.handle(IPC.windowToggleMaximize, (event): IpcResult<null> => {
    const window = windowOf(event)
    if (!window) return NO_WINDOW
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
    return ok(null)
  })

  ipcMain.handle(IPC.windowClose, (event): IpcResult<null> => {
    const window = windowOf(event)
    if (!window) return NO_WINDOW
    window.close()
    return ok(null)
  })

  ipcMain.handle(IPC.windowIsMaximized, (event): IpcResult<WindowMaximizedEvent> => {
    const window = windowOf(event)
    if (!window) return NO_WINDOW
    return ok({ maximized: window.isMaximized() })
  })

  return () => {
    ipcMain.removeHandler(IPC.windowMinimize)
    ipcMain.removeHandler(IPC.windowToggleMaximize)
    ipcMain.removeHandler(IPC.windowClose)
    ipcMain.removeHandler(IPC.windowIsMaximized)
    ipcMain.removeListener(IPC.startupTheme, onStartupTheme)
  }
}
