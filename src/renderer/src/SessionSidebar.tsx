import { useState } from 'react'
import type { Tab } from './tabs'

type Props = {
  tabs: readonly Tab[]
  activeId?: string
  collapsed: boolean
  onActivate: (id: string) => void
  onClose: (id: string) => void
  onRename: (id: string, title: string) => void
  onNew: () => void
}

/** 会话行第二行：SSH 显示连接目标，本地显示实际 shell 名。 */
function tabMeta(tab: Tab): string {
  if (tab.kind === 'local') return tab.shellName ?? '本地终端'
  return `${tab.host.username}@${tab.host.host}:${tab.host.port}`
}

/** 悬浮提示：本地标签没有主机地址，用实际 shell 名代替 username@host:port。 */
function tabTooltip(tab: Tab): string {
  if (tab.kind === 'local') return tab.shellName ? `${tab.title} · ${tab.shellName}` : tab.title
  return `${tab.title} · ${tab.host.username}@${tab.host.host}:${tab.host.port}`
}

/**
 * 左侧会话栏：顶部渐变「新建会话」，下面是可滚动的会话列表。
 * 收起时整列隐藏而不是变窄，终端因此能拿回完整宽度。
 */
export default function SessionSidebar({ tabs, activeId, collapsed, onActivate, onClose, onRename, onNew }: Props) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')

  const commit = (): void => {
    if (editingId) onRename(editingId, draft)
    setEditingId(null)
  }

  return (
    <aside id="sessions-sidebar" className="sidebar" aria-label="会话栏" hidden={collapsed}>
      <button type="button" className="sidebar__new" onClick={onNew}>
        <svg viewBox="0 0 14 14" aria-hidden="true" focusable="false">
          <path d="M7 2.5v9M2.5 7h9" />
        </svg>
        <span>新建会话</span>
      </button>

      <div className="sidebar__list" role="tablist" aria-label="会话" aria-orientation="vertical">
        {tabs.map((tab) => {
          const active = tab.id === activeId
          return (
            <div key={tab.id} className={`session${active ? ' session--active' : ''}`} role="presentation">
              {editingId === tab.id ? (
                <input
                  className="session__rename"
                  autoFocus
                  value={draft}
                  aria-label="会话名称"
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
                  className="session__label"
                  title={tabTooltip(tab)}
                  onClick={() => onActivate(tab.id)}
                  onDoubleClick={() => {
                    setEditingId(tab.id)
                    setDraft(tab.title)
                  }}
                >
                  <span className={`session__dot session__dot--${tab.status}`} aria-hidden="true" />
                  <span className="session__text">
                    <span className="session__title">{tab.title}</span>
                    <span className="session__meta" aria-hidden="true">
                      {tabMeta(tab)}
                    </span>
                  </span>
                </button>
              )}
              <button
                type="button"
                className="session__close"
                aria-label={`关闭 ${tab.title}`}
                onClick={() => onClose(tab.id)}
              >
                ×
              </button>
            </div>
          )
        })}
        {tabs.length === 0 && <p className="sidebar__empty">没有打开的会话</p>}
      </div>
    </aside>
  )
}
