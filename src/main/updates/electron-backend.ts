import { autoUpdater } from 'electron-updater'
import type {
  UpdateBackend,
  UpdateCheckOutcome,
  UpdateDownloadedListener,
  UpdateErrorListener,
  UpdateProgressListener,
} from './backend'

/**
 * 真实 electron-updater 的薄适配器：只把检查/下载/安装调用与事件映射成服务接口，
 * 并通过配置杜绝自动下载、普通退出自动安装、预发布与降级。
 */
export function createElectronUpdateBackend(): UpdateBackend {
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.allowPrerelease = false
  autoUpdater.allowDowngrade = false

  const progressListeners = new Set<UpdateProgressListener>()
  const downloadedListeners = new Set<UpdateDownloadedListener>()
  const errorListeners = new Set<UpdateErrorListener>()

  autoUpdater.on('download-progress', (info) => {
    for (const listener of [...progressListeners]) listener(info.percent)
  })
  autoUpdater.on('update-downloaded', (info) => {
    for (const listener of [...downloadedListeners]) {
      listener({ version: info.version, downloadedFile: info.downloadedFile })
    }
  })
  // 检查/下载失败时 electron-updater 既 emit('error') 又拒绝 Promise；不挂监听会被当作未捕获异常。
  autoUpdater.on('error', (error) => {
    for (const listener of [...errorListeners]) listener(error)
  })

  return {
    async checkForUpdates(): Promise<UpdateCheckOutcome> {
      const result = await autoUpdater.checkForUpdates()
      if (result?.isUpdateAvailable) {
        return { kind: 'available', version: result.updateInfo.version }
      }
      return { kind: 'not-available' }
    },
    async downloadUpdate(): Promise<void> {
      await autoUpdater.downloadUpdate()
    },
    quitAndInstall(silent: boolean, runAfter: boolean): void {
      autoUpdater.quitAndInstall(silent, runAfter)
    },
    onProgress(listener: UpdateProgressListener): () => void {
      progressListeners.add(listener)
      return () => {
        progressListeners.delete(listener)
      }
    },
    onDownloaded(listener: UpdateDownloadedListener): () => void {
      downloadedListeners.add(listener)
      return () => {
        downloadedListeners.delete(listener)
      }
    },
    onError(listener: UpdateErrorListener): () => void {
      errorListeners.add(listener)
      return () => {
        errorListeners.delete(listener)
      }
    },
  }
}
