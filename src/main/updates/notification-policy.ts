import type { UpdateState } from '../../shared/ipc'

export type UpdateNotificationContext = {
  /** 测试假后端或测试环境关闭真实系统通知。 */
  enabled: boolean
  minimized: boolean
  supported: boolean
  notified: ReadonlySet<string>
}

/** 每个版本每次运行最多一条系统通知；只对发现新版本/已下载待安装的状态生效。 */
export function shouldNotifyUpdate(state: UpdateState, context: UpdateNotificationContext): string | null {
  if (!context.enabled || !context.minimized || !context.supported) return null
  if (state.phase !== 'available' && state.phase !== 'ready') return null
  return context.notified.has(state.version) ? null : state.version
}
