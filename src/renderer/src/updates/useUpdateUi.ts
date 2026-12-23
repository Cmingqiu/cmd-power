import { useCallback, useEffect, useState } from 'react'
import type { UpdateState } from '../../../shared/ipc'
import { api } from '../api'

export type UpdateUi = {
  state: UpdateState
  dismissedVersion: string | null
  check: () => void
  dismiss: (version: string) => void
  confirm: () => void
  confirmSafety: () => void
  later: (version: string) => void
  cancelCountdown: () => void
  installReady: () => void
  retry: () => void
}

function request(action: () => Promise<null>): void {
  void action().catch(() => {})
}

/** 渲染层唯一订阅更新状态的地方；「稍后」只记在本次运行内存里，不改变主进程状态。 */
export function useUpdateUi(): UpdateUi {
  const [state, setState] = useState<UpdateState>({ phase: 'idle' })
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    let received = false
    const unsubscribe = api.updates.onState((next) => {
      received = true
      if (!cancelled) setState(next)
    })
    api.updates.getState().then(
      (latest) => {
        if (!cancelled && !received) setState(latest)
      },
      () => {},
    )
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  const check = useCallback((): void => {
    // 手动检查清掉本次运行的稍后记录：同版本若仍可用，提示会再次出现。
    setDismissedVersion(null)
    request(api.updates.check)
  }, [])

  const dismiss = useCallback((version: string): void => {
    setDismissedVersion(version)
  }, [])

  const confirm = useCallback((): void => request(api.updates.confirm), [])
  const confirmSafety = useCallback((): void => request(api.updates.confirmSafety), [])
  /** 安全框的「稍后」（含 Esc/关闭）：主进程回到待处理状态，同时本次运行不再自动提示该版本。 */
  const later = useCallback((version: string): void => {
    setDismissedVersion(version)
    request(api.updates.later)
  }, [])
  const cancelCountdown = useCallback((): void => request(api.updates.cancelCountdown), [])
  const installReady = useCallback((): void => request(api.updates.installReady), [])
  const retry = useCallback((): void => request(api.updates.retry), [])

  return {
    state,
    dismissedVersion,
    check,
    dismiss,
    confirm,
    confirmSafety,
    later,
    cancelCountdown,
    installReady,
    retry,
  }
}
