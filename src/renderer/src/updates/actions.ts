import type { UpdateState } from '../../../shared/ipc'

export type UpdateActionVisibility = {
  busy: boolean
  later: boolean
  confirm: boolean
  cancelCountdown: boolean
  installReady: boolean
  retry: boolean
}

/** 阶段 → 可用动作的唯一推导；关于页与右下角提示共用，避免忙碌/按钮判断漂移。 */
export function updateActionVisibility(state: UpdateState): UpdateActionVisibility {
  return {
    busy:
      state.phase === 'checking' ||
      state.phase === 'downloading' ||
      state.phase === 'safety' ||
      state.phase === 'countdown' ||
      state.phase === 'installing',
    later: state.phase === 'available' || state.phase === 'ready',
    confirm: state.phase === 'available',
    cancelCountdown: state.phase === 'countdown',
    installReady: state.phase === 'ready',
    retry: state.phase === 'error' && state.stage !== 'check',
  }
}
