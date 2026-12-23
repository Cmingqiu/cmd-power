import type { UpdateState } from '../../../shared/ipc'
import { visibleUpdatePrompt } from './prompt'

type Props = {
  state: UpdateState
  dismissedVersion: string | null
  onLater: (version: string) => void
}

/** 应用窗口右下角的非模态更新提示；不抢焦点、不覆盖终端输入，无确认按钮。 */
export default function UpdateToast({ state, dismissedVersion, onLater }: Props) {
  const version = visibleUpdatePrompt(state, dismissedVersion)
  if (!version) return null
  return (
    <div className="update-toast" role="status" aria-live="polite" data-testid="update-toast" data-phase={state.phase}>
      <span className="update-toast__text">
        {state.phase === 'ready' ? `新版本 ${version} 已下载` : `发现新版本 ${version}`}
      </span>
      <button type="button" onClick={() => onLater(version)}>
        稍后
      </button>
    </div>
  )
}
