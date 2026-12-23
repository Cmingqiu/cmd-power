import { Notification, type BrowserWindow } from 'electron'
import type { UpdateState } from '../../shared/ipc'
import { shouldNotifyUpdate } from './notification-policy'

export type UpdateNotifierOptions = {
  getWindow: () => BrowserWindow | undefined
  /** 假后端模式或测试环境传 false：不构造真实系统通知。 */
  enabled: boolean
}

export function createUpdateNotifier(options: UpdateNotifierOptions): (state: UpdateState) => void {
  const notified = new Set<string>()
  const live = new Set<Notification>()

  return (state) => {
    const window = options.getWindow()
    const minimized = Boolean(window && !window.isDestroyed() && window.isMinimized())
    const version = shouldNotifyUpdate(state, {
      enabled: options.enabled,
      minimized,
      supported: options.enabled && Notification.isSupported(),
      notified,
    })
    if (!version) return

    notified.add(version)
    const notification = new Notification({
      title: '发现新版本',
      body: `cmdpower ${version} 可用，点击返回应用查看更新。`,
    })
    live.add(notification)
    notification.on('close', () => {
      live.delete(notification)
    })
    notification.on('click', () => {
      const target = options.getWindow()
      if (!target || target.isDestroyed()) return
      if (target.isMinimized()) target.restore()
      target.show()
      target.focus()
    })
    notification.show()
  }
}
