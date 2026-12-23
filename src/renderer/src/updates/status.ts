import type { UpdateState } from '../../../shared/ipc'
import { updateErrorText } from '../error-text'

/** 关于页「更新状态」的一行中文推导；状态类型与主进程共享，后续阶段无需改字段名。 */
export function updateStatusText(state: UpdateState): string {
  switch (state.phase) {
    case 'idle':
      return '空闲'
    case 'checking':
      return '正在检查更新…'
    case 'up-to-date':
      return '已是最新'
    case 'available':
      return `发现新版本 ${state.version}`
    case 'downloading':
      return `正在下载 ${state.version}（${state.percent}%）`
    case 'safety':
      return state.next === 'download'
        ? `新版本 ${state.version} 等待确认下载`
        : `新版本 ${state.version} 等待确认安装`
    case 'countdown':
      return `将在 ${state.seconds} 秒后重启安装 ${state.version}`
    case 'ready':
      return `新版本 ${state.version} 已下载，等待安装`
    case 'installing':
      return `正在安装 ${state.version}`
    case 'error': {
      const prefix =
        state.stage === 'check' ? '检查更新失败' : state.stage === 'download' ? '下载更新失败' : '安装更新失败'
      return `${prefix}：${updateErrorText(state.code)}`
    }
  }
}
