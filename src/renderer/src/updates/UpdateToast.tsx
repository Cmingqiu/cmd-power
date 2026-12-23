import type { UpdateState } from '../../../shared/ipc'
import { updateActionVisibility } from './actions'
import { confirmUpdateLabel, visibleUpdatePrompt } from './prompt'
import { updateStatusText } from './status'

type Props = {
  state: UpdateState
  autoUpdate: boolean
  dismissedVersion: string | null
  onLater: (version: string) => void
  onConfirm: () => void
  onCancelCountdown: () => void
  onInstallReady: () => void
  onRetry: () => void
}

/** 应用窗口右下角的非模态更新提示：不抢焦点、不覆盖终端输入，按钮只在对应阶段出现。 */
export default function UpdateToast(props: Props) {
  const { state } = props
  if (visibleUpdatePrompt(state, props.dismissedVersion) === null) return null
  const actions = updateActionVisibility(state)
  const pendingVersion = state.phase === 'available' || state.phase === 'ready' ? state.version : ''
  return (
    <div className="update-toast" data-testid="update-toast" data-phase={state.phase}>
      <div className="update-toast__body" role="status" aria-live="polite">
        <span className="update-toast__text">{updateStatusText(state)}</span>
        {state.phase === 'downloading' && (
          <progress
            className="update-progress update-toast__progress"
            aria-label="更新下载进度"
            max={100}
            value={state.percent}
          >
            {state.percent}%
          </progress>
        )}
      </div>
      <div className="update-toast__actions">
        {actions.later && (
          <button type="button" onClick={() => props.onLater(pendingVersion)}>
            稍后
          </button>
        )}
        {actions.confirm && (
          <button type="button" className="primary" onClick={props.onConfirm}>
            {confirmUpdateLabel(props.autoUpdate)}
          </button>
        )}
        {actions.installReady && (
          <button type="button" className="primary" onClick={props.onInstallReady}>
            重启并安装
          </button>
        )}
        {actions.cancelCountdown && (
          <button type="button" onClick={props.onCancelCountdown}>
            取消
          </button>
        )}
        {actions.retry && (
          <button type="button" className="primary" onClick={props.onRetry}>
            重试
          </button>
        )}
      </div>
    </div>
  )
}
