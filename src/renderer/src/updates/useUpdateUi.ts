import { useCallback, useEffect, useState } from 'react'
import type { UpdateState } from '../../../shared/ipc'
import { api } from '../api'

export type UpdateUi = {
  state: UpdateState
  dismissedVersion: string | null
  check: () => void
  dismiss: (version: string) => void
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
    void api.updates.check().catch(() => {})
  }, [])

  const dismiss = useCallback((version: string): void => {
    setDismissedVersion(version)
  }, [])

  return { state, dismissedVersion, check, dismiss }
}
