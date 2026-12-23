import { join } from 'node:path'
import { app, BrowserWindow, session, shell } from 'electron'
import { IPC } from '../shared/ipc'
import { createSafeStorageCipher } from './cipher'
import { HostCatalog } from './hosts/catalog'
import { knownHostsPath, registerIpc } from './ipc'
import { KnownHostsFile } from './ssh/known-hosts'
import { SshPool } from './ssh/pool'
import { HostsStore } from './store/hosts'
import { HistoryStore } from './store/history'
import { SessionStateStore } from './store/session-state'
import { SettingsStore } from './store/settings'
import { createElectronUpdateBackend } from './updates/electron-backend'
import { createFakeUpdateBackend, fakeUpdateCountdownSeconds, fakeUpdateTiming } from './updates/fake-backend'
import { createNoopUpdateBackend } from './updates/noop-backend'
import { createUpdateNotifier } from './updates/notifications'
import { PendingUpdateStore } from './updates/pending-store'
import { UpdateService } from './updates/service'
import { createMainWindow, registerWindowIpc } from './window'
import { applyWindowTheme } from './window-theme'

const RENDERER_DEV_URL = process.env['ELECTRON_RENDERER_URL']

/** 生产环境在主进程侧再加一层 CSP，比 index.html 的 meta 更严：不放行内联脚本、不放行 data: 图片。 */
const PRODUCTION_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
].join('; ')

// 端到端测试用独立的数据目录，避免污染真实用户数据。
if (process.env['CMDPOWER_USER_DATA']) {
  app.setPath('userData', process.env['CMDPOWER_USER_DATA'])
}
if (process.platform === 'win32') app.setAppUserModelId('dev.cmdpower.app')

let mainWindow: BrowserWindow | undefined
let disposeServices: (() => void) | undefined
let disposeWindow: (() => void) | undefined
let flushSessionState: (() => Promise<void>) | undefined
let quitFlushStarted = false

function createWindow(): BrowserWindow {
  return createMainWindow({
    preload: join(__dirname, '../preload/index.js'),
    load: (win) => {
      // 渲染进程里的外链一律交给系统浏览器，不在应用内开新窗口。
      win.webContents.setWindowOpenHandler(({ url }) => {
        void shell.openExternal(url)
        return { action: 'deny' }
      })

      if (!app.isPackaged && RENDERER_DEV_URL) {
        void win.loadURL(withTestFlags(RENDERER_DEV_URL))
      } else {
        void win.loadFile(join(__dirname, '../renderer/index.html'), { search: testSearch() })
      }
    },
  })
}

/** 端到端测试在无 GPU 的环境下要退回 DOM 渲染器，文本才可被断言。 */
function testSearch(): string {
  return process.env['CMDPOWER_NO_WEBGL'] ? '?noWebgl=1' : ''
}

function withTestFlags(url: string): string {
  if (!process.env['CMDPOWER_NO_WEBGL']) return url
  return `${url}${url.includes('?') ? '&' : '?'}noWebgl=1`
}

app.whenReady().then(async () => {
  // 开发态由 Vite dev server 承担页面来源与 HMR，生产态才收紧 CSP。
  if (!RENDERER_DEV_URL) {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [PRODUCTION_CSP] },
      })
    })
  }

  // 终端的复制粘贴依赖剪贴板读写；只放开这两项，其余权限一律拒绝。
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission === 'clipboard-read' || permission === 'clipboard-sanitized-write')
  })

  const userData = app.getPath('userData')
  const hosts = new HostsStore(userData, createSafeStorageCipher())
  const history = new HistoryStore(userData)
  const settings = new SettingsStore(userData)
  const sessionState = new SessionStateStore(userData)
  // 建窗前拿到已保存的应用主题：窗口底色与 preload 首帧都以它为准。
  const saved = await settings.read().catch(() => undefined)
  applyWindowTheme(undefined, saved?.theme ?? 'dark')
  // 假后端只在 main 入口由显式环境变量选择；生产（已打包且未设测试变量）才接真实 electron-updater。
  const fakeUpdates = process.env['CMDPOWER_TEST_UPDATE'] === '1'
  const updateBackend = fakeUpdates
    ? createFakeUpdateBackend(process.env, { cacheDir: join(userData, 'fake-update-cache') })
    : app.isPackaged
      ? createElectronUpdateBackend()
      : createNoopUpdateBackend()
  const notifyUpdate = createUpdateNotifier({ getWindow: () => mainWindow, enabled: !fakeUpdates })
  const updates = new UpdateService({
    backend: updateBackend,
    autoUpdateEnabled: saved?.autoUpdate ?? true,
    pendingStore: new PendingUpdateStore(userData),
    currentVersion: app.getVersion(),
    ...(fakeUpdates
      ? { ...fakeUpdateTiming(process.env), countdownSeconds: fakeUpdateCountdownSeconds(process.env) }
      : {}),
    // 安装前先等既有会话清单落盘流程完成；普通退出仍走自己的 before-quit 流程。
    beforeInstall: () => flushSessionState?.() ?? Promise.resolve(),
    onState: (state) => {
      try {
        notifyUpdate(state)
      } catch {
        // 系统通知异常不能打断更新状态机与界面的状态推送。
      }
      const window = mainWindow
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
        try {
          window.webContents.send(IPC.updatesState, state)
        } catch {
          // 窗口正在销毁时忽略；渲染层重新挂载会用 getState 拿完整快照。
        }
      }
    },
  })
  const catalog = new HostCatalog({ hosts, aliasesFile: join(userData, 'config-aliases.json') })
  const knownHosts = new KnownHostsFile(knownHostsPath())
  const pool = new SshPool()
  const services = registerIpc({
    hosts,
    history,
    settings,
    sessionState,
    catalog,
    knownHosts,
    pool,
    updates,
    getWindow: () => mainWindow,
  })
  flushSessionState = services.flushSessionState
  disposeServices = () => {
    services.dispose()
    updates.dispose()
    pool.dispose()
    flushSessionState = undefined
  }

  disposeWindow = registerWindowIpc()
  mainWindow = createWindow()
  mainWindow.on('closed', () => {
    mainWindow = undefined
  })
  updates.start()

  if (process.env['CMDPOWER_DEBUG']) {
    // 心跳：如果主进程事件循环被卡住，这个日志会停。
    setInterval(() => console.log('[main] tick', Date.now()), 1_000).unref()
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow()
  })
})

app.on('before-quit', (event) => {
  if (process.env['CMDPOWER_DEBUG']) console.log('[app] before-quit')
  // 渲染层每次清单变化都发一笔 IPC 写入：正常退出前先等它落盘，别在窗口关掉的瞬间丢掉。
  if (!quitFlushStarted && flushSessionState) {
    quitFlushStarted = true
    event.preventDefault()
    void flushSessionState().finally(() => app.quit())
    return
  }
  disposeWindow?.()
  disposeWindow = undefined
  disposeServices?.()
  disposeServices = undefined
})

app.on('window-all-closed', () => {
  if (process.env['CMDPOWER_DEBUG']) console.log('[app] window-all-closed')
  if (process.platform !== 'darwin') app.quit()
})
