import { useEffect, useRef } from 'react'
import type { UpdateState } from '../../../shared/ipc'
import DialogShell from '../DialogShell'

type SafetyState = Extract<UpdateState, { phase: 'safety' }>

type Props = {
  state: SafetyState
  connectedTerminals: number
  unsavedDrafts: number
  onLater: () => void
  onConfirm: () => void
}

/** 第二次也是最后一次明确确认：默认落在「稍后」，Esc/关闭/遮罩都按稍后处理。 */
export default function SafetyDialog({ state, connectedTerminals, unsavedDrafts, onLater, onConfirm }: Props) {
  const laterRef = useRef<HTMLButtonElement>(null)
  const restoreFrameRef = useRef<number | null>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (restoreFrameRef.current !== null) {
      cancelAnimationFrame(restoreFrameRef.current)
      restoreFrameRef.current = null
    }
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    laterRef.current?.focus()
    return () => {
      // 等主进程状态与最上层弹框的 DOM 更新后再还焦点，避免落回已卸载的按钮。
      restoreFrameRef.current = requestAnimationFrame(() => {
        restoreFrameRef.current = null
        const previous = previousFocusRef.current
        if (previous?.isConnected) {
          previous.focus()
          return
        }
        const fallback =
          document.querySelector<HTMLElement>('.about-update-actions button.primary') ??
          document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ??
          document.querySelector<HTMLElement>('.dialog-backdrop .dialog__header button.dialog__close') ??
          document.querySelector<HTMLElement>('.update-toast button.primary')
        fallback?.focus()
      })
    }
  }, [])

  const reasons: string[] = []
  if (connectedTerminals > 0) {
    reasons.push(`还有 ${connectedTerminals} 个已连接的终端会话，更新会中断它们。`)
  }
  if (unsavedDrafts > 0) {
    reasons.push(`还有 ${unsavedDrafts} 个文件有未保存的修改，更新会丢失这些草稿。`)
  }
  if (reasons.length === 0) {
    reasons.push('之前检测到的工作现场风险仍需你确认后才能继续。')
  }

  const confirmingDownload = state.next === 'download'
  const title = confirmingDownload ? '仍要更新吗？' : '仍要重启并安装吗？'
  const nextStep = confirmingDownload
    ? `继续后将开始下载新版本 ${state.version}；下载完成后会直接重启并安装，不再倒计时或再次确认。`
    : `新版本 ${state.version} 已下载；继续后将直接重启并安装，不再倒计时。`

  return (
    <DialogShell
      title={title}
      narrow
      className="update-safety"
      closeOnBackdrop
      onClose={onLater}
      footer={
        <div className="dialog__actions">
          <button ref={laterRef} type="button" autoFocus onClick={onLater}>
            稍后
          </button>
          <button type="button" className="primary" onClick={onConfirm}>
            {confirmingDownload ? '仍然更新' : '仍然重启并安装'}
          </button>
        </div>
      }
    >
      <div className="update-safety__content">
        <p>检测到以下可能被更新中断的工作：</p>
        <ul className="update-safety__reasons">
          {reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
        <p className="update-safety__next">{nextStep}</p>
      </div>
    </DialogShell>
  )
}
