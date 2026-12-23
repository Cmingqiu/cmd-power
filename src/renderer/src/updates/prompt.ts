import type { UpdateState } from '../../../shared/ipc'

/** 自动更新开启时是确认本次更新；关闭后手动路径是下载并更新。两者都代表同一次授权。 */
export function confirmUpdateLabel(autoUpdateEnabled: boolean): string {
  return autoUpdateEnabled ? '确认更新' : '下载并更新'
}

/**
 * 右下角提示是否可见，返回要显示的版本号（缺失版本时为可见的 ''）：
 * - available/ready 受本次运行「稍后」的版本号去重；
 * - downloading/countdown/installing 与下载/安装失败始终可见，不被稍后隐藏；
 * - 检查阶段只在关于页显示，安全确认由全局安全确认框承接，都不走提示。
 */
export function visibleUpdatePrompt(state: UpdateState, dismissedVersion: string | null): string | null {
  switch (state.phase) {
    case 'available':
    case 'ready':
      return state.version === dismissedVersion ? null : state.version
    case 'downloading':
    case 'countdown':
    case 'installing':
      return state.version
    case 'error':
      if (state.stage === 'check') return null
      return state.version ?? ''
    default:
      return null
  }
}
