import { join } from 'node:path'
import { app, BrowserWindow, session, shell } from 'electron'
import { createSafeStorageCipher } from './cipher'
import { HostCatalog } from './hosts/catalog'
import { knownHostsPath, registerIpc } from './ipc'
import { KnownHostsFile } from './ssh/known-hosts'
import { SshPool } from './ssh/pool'
import { HostsStore } from './store/hosts'

const RENDERER_DEV_URL = process.env['ELECTRON_RENDERER_URL']

// 端到端测试用独立的数据目录，避免污染真实用户数据。
if (process.env['CMDPOWER_USER_DATA']) {
  app.setPath('userData', process.env['CMDPOWER_USER_DATA'])
}

let mainWindow: BrowserWindow | undefined
let disposeServices: (() => void) | undefined

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'cmdpower',
    backgroundColor: '#111318',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })

  win.once('ready-to-show', () => win.show())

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

  return win
}

/** 端到端测试在无 GPU 的环境下要退回 DOM 渲染器，文本才可被断言。 */
function testSearch(): string {
  return process.env['CMDPOWER_NO_WEBGL'] ? '?noWebgl=1' : ''
}

function withTestFlags(url: string): string {
  if (!process.env['CMDPOWER_NO_WEBGL']) return url
  return `${url}${url.includes('?') ? '&' : '?'}noWebgl=1`
}

app.whenReady().then(() => {
  // 终端的复制粘贴依赖剪贴板读写；只放开这两项，其余权限一律拒绝。
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission === 'clipboard-read' || permission === 'clipboard-sanitized-write')
  })

  const userData = app.getPath('userData')
  const hosts = new HostsStore(userData, createSafeStorageCipher())
  const catalog = new HostCatalog({ hosts, aliasesFile: join(userData, 'config-aliases.json') })
  const knownHosts = new KnownHostsFile(knownHostsPath())
  const pool = new SshPool()
  const services = registerIpc({ hosts, catalog, knownHosts, pool, getWindow: () => mainWindow })
  disposeServices = () => {
    services.dispose()
    pool.dispose()
  }

  mainWindow = createWindow()
  mainWindow.on('closed', () => {
    mainWindow = undefined
  })

  if (process.env['CMDPOWER_DEBUG']) {
    // 心跳：如果主进程事件循环被卡住，这个日志会停。
    setInterval(() => console.log('[main] tick', Date.now()), 1_000).unref()
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow()
  })
})

app.on('before-quit', () => {
  if (process.env['CMDPOWER_DEBUG']) console.log('[app] before-quit')
  disposeServices?.()
  disposeServices = undefined
})

app.on('window-all-closed', () => {
  if (process.env['CMDPOWER_DEBUG']) console.log('[app] window-all-closed')
  if (process.platform !== 'darwin') app.quit()
})
