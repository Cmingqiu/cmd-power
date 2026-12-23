import { autoUpdater } from 'electron-updater'
import type { UpdateBackend, UpdateCheckOutcome } from './backend'

/**
 * 真实 electron-updater 的薄适配器：只把检查调用与结果映射成服务接口，
 * 并通过配置杜绝自动下载、普通退出自动安装、预发布与降级。
 */
export function createElectronUpdateBackend(): UpdateBackend {
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.allowPrerelease = false
  autoUpdater.allowDowngrade = false
  // electron-updater 在检查失败时同时 emit('error') 与拒绝 Promise；不挂监听会被 EventEmitter 当作未捕获异常。
  autoUpdater.on('error', () => {})

  return {
    async checkForUpdates(): Promise<UpdateCheckOutcome> {
      const result = await autoUpdater.checkForUpdates()
      if (result?.isUpdateAvailable) {
        return { kind: 'available', version: result.updateInfo.version }
      }
      return { kind: 'not-available' }
    },
  }
}
