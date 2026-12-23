import type { UpdateState } from '../../../shared/ipc'

/**
 * 应用内提示只对「发现新版本 / 已下载待安装」显示；稍后按版本号记在渲染层本次运行内存里，
 * 不改变主进程状态，所以关于页仍展示真实状态。
 */
export function visibleUpdatePrompt(state: UpdateState, dismissedVersion: string | null): string | null {
  if (state.phase !== 'available' && state.phase !== 'ready') return null
  return state.version === dismissedVersion ? null : state.version
}
