import { useState } from 'react'
import type { Tab } from './tabs'

type Props = {
  tabs: readonly Tab[]
  activeId?: string
  onActivate: (id: string) => void
  onClose: (id: string) => void
  onRename: (id: string, title: string) => void
  onNew: () => void
}

/** 标签悬浮提示：本地标签没有主机地址，用实际 shell 名代替 username@host:port。 */
function tabTooltip(tab: Tab): string {
  if (tab.kind === 'local') return tab.shellName ? `${tab.title} · ${tab.shellName}` : tab.title
  return `${tab.title} · ${tab.host.username}@${tab.host.host}:${tab.host.port}`
}

/** 标签栏：单击切换、双击重命名、× 关闭；数量超出宽度时横向滚动。 */
export default function TabBar({ tabs, activeId, onActivate, onClose, onRename, onNew }: Props) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')

  const commit = (): void => {
    if (editingId) onRename(editingId, draft)
    setEditingId(null)
  }

  return (
    <div className="tabbar" role="tablist" aria-label="终端标签">
      {tabs.map((tab) => {
        const active = tab.id === activeId
        return (
          <div key={tab.id} className={`tab${active ? ' tab--active' : ''}`} role="presentation">
            {editingId === tab.id ? (
              <input
                className="tab__rename"
                autoFocus
                value={draft}
                aria-label="标签名称"
                onChange={(event) => setDraft(event.target.value)}
                onBlur={commit}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    commit()
                  } else if (event.key === 'Escape') {
                    setEditingId(null)
                  }
                }}
              />
            ) : (
              <button
                type="button"
                role="tab"
                aria-selected={active}
                className="tab__label"
                title={tabTooltip(tab)}
                onClick={() => onActivate(tab.id)}
                onDoubleClick={() => {
                  setEditingId(tab.id)
                  setDraft(tab.title)
                }}
              >
                <span className={`tab__dot tab__dot--${tab.status}`} aria-hidden="true" />
                <span className="tab__title">{tab.title}</span>
              </button>
            )}
            <button type="button" className="tab__close" aria-label={`关闭 ${tab.title}`} onClick={() => onClose(tab.id)}>
              ×
            </button>
          </div>
        )
      })}
      <button type="button" className="tabbar__add" aria-label="新建标签" onClick={onNew}>
        +
      </button>
    </div>
  )
}
