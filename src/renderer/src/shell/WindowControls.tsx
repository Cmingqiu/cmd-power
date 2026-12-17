import { useEffect, useState } from 'react'
import { api } from '../api'

/**
 * 自绘窗口三键：命中区 26px，与设计稿 `.iconbtn` 同一规格。
 * 最大化图标不靠点击自证，而是跟随主进程的 `window:maximized` 事件（系统手势、Aero Snap 同样覆盖）。
 */
export default function WindowControls() {
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    let disposed = false
    let eventSeen = false
    // 先订阅再查询：查询返回旧状态时不会覆盖期间到达的事件。
    const off = api.window.onMaximized((state) => {
      eventSeen = true
      setMaximized(state.maximized)
    })
    void api.window
      .isMaximized()
      .then((state) => {
        if (!disposed && !eventSeen) setMaximized(state.maximized)
      })
      .catch(() => {})
    return () => {
      disposed = true
      off()
    }
  }, [])

  return (
    <div className="wincontrols">
      <button
        type="button"
        className="wincontrols__btn"
        data-testid="window-minimize"
        aria-label="最小化"
        title="最小化"
        onClick={() => void api.window.minimize().catch(() => {})}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M5 12h14" />
        </svg>
      </button>
      <button
        type="button"
        className="wincontrols__btn"
        data-testid="window-maximize"
        data-maximized={maximized ? 'true' : 'false'}
        aria-label={maximized ? '还原' : '最大化'}
        title={maximized ? '还原' : '最大化'}
        onClick={() => void api.window.toggleMaximize().catch(() => {})}
      >
        {maximized ? (
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <rect x="8.5" y="5" width="10.5" height="10.5" rx="1.6" />
            <rect x="5" y="8.5" width="10.5" height="10.5" rx="1.6" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <rect x="6" y="6" width="12" height="12" rx="1.6" />
          </svg>
        )}
      </button>
      <button
        type="button"
        className="wincontrols__btn wincontrols__btn--close"
        data-testid="window-close"
        aria-label="关闭"
        title="关闭"
        onClick={() => void api.window.close().catch(() => {})}
      >
        <CloseIcon />
      </button>
    </div>
  )
}

/** 窗口关闭键与弹框关闭键共用的图形，只改按钮容器，不改线形。 */
export function CloseIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M7 7l10 10M17 7L7 17" />
    </svg>
  )
}
