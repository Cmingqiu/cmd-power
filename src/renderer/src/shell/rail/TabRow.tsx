import { useRef, useState } from 'react'
import type { Tab } from '../../tabs'

type Props = {
  tab: Tab
  active: boolean
  renaming: boolean
  onActivate: () => void
  onClose: () => void
  onCommitRename: (value: string) => void
  onStartRename: () => void
  onCancelRename: () => void
  onContextMenu: (x: number, y: number) => void
}

/** 悬浮提示：本地标签没有主机地址，用实际 shell 名代替 username@host:port。 */
function tooltip(tab: Tab): string {
  if (tab.kind === 'local') return tab.shellName ? `${tab.title} · ${tab.shellName}` : tab.title
  return `${tab.title} · ${tab.host.username}@${tab.host.host}:${tab.host.port}`
}

/** 改名输入框随行挂载：进入编辑就带当前名称，回车/失焦提交，Esc 取消。 */
function RenameInput(props: { initial: string; onCommit: (value: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(props.initial)
  /** 回车与卸载引起的 blur 会先后到达，只认第一次结束信号。 */
  const settled = useRef(false)

  const commit = (): void => {
    if (settled.current) return
    settled.current = true
    props.onCommit(value)
  }

  return (
    <input
      className="tab__rename"
      autoFocus
      value={value}
      aria-label="会话名称"
      onChange={(event) => setValue(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          commit()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          if (settled.current) return
          settled.current = true
          props.onCancel()
        }
      }}
    />
  )
}

/** 会话行：状态点 + 名称 + 关闭按钮；激活态、悬停态与右键菜单入口都在这一层。 */
export default function TabRow(props: Props) {
  const { tab, active } = props
  return (
    <div
      className={`tab${active ? ' is-active' : ''}`}
      role="presentation"
      data-testid={`tab-${tab.title}`}
      title={tooltip(tab)}
      onContextMenu={(event) => {
        event.preventDefault()
        props.onContextMenu(event.clientX, event.clientY)
      }}
    >
      {props.renaming ? (
        <RenameInput initial={tab.title} onCommit={props.onCommitRename} onCancel={props.onCancelRename} />
      ) : (
        <button
          type="button"
          role="tab"
          aria-selected={active}
          className="tab__label"
          onClick={props.onActivate}
          onDoubleClick={props.onStartRename}
        >
          <span className={`dot dot--${tab.status}`} aria-hidden="true" />
          <span className="tab__name">{tab.title}</span>
        </button>
      )}
      <button type="button" className="tab__close" aria-label={`关闭 ${tab.title}`} onClick={props.onClose}>
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M7 7l10 10M17 7l-10 10" />
        </svg>
      </button>
    </div>
  )
}
