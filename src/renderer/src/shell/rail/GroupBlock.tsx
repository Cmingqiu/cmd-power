import type { GroupView } from '../../tabs'
import TabRow from './TabRow'

type Props = {
  group: GroupView
  collapsed: boolean
  activeId?: string
  renamingId: string | null
  onToggle: () => void
  onActivate: (id: string) => void
  onClose: (id: string) => void
  onCommitRename: (id: string, value: string) => void
  onStartRename: (id: string) => void
  onCancelRename: () => void
  onContextMenu: (id: string, x: number, y: number) => void
}

/** 一个分组：头部固定显示名称与计数，折叠只收起成员行。 */
export default function GroupBlock(props: Props) {
  const { group, collapsed } = props
  return (
    <div className={`group${collapsed ? ' is-collapsed' : ''}`}>
      <button
        type="button"
        className="group__head"
        data-testid={`group-${group.name}`}
        aria-expanded={!collapsed}
        onClick={props.onToggle}
      >
        <svg className="chev" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M9 5l7 7-7 7" />
        </svg>
        <span className="group__name">{group.name}</span>
        <span className="group__count">{group.count}</span>
      </button>
      {!collapsed && (
        <div className="tabs">
          {group.tabs.map((tab) => (
            <TabRow
              key={tab.id}
              tab={tab}
              active={tab.id === props.activeId}
              renaming={tab.id === props.renamingId}
              onActivate={() => props.onActivate(tab.id)}
              onClose={() => props.onClose(tab.id)}
              onCommitRename={(value) => props.onCommitRename(tab.id, value)}
              onStartRename={() => props.onStartRename(tab.id)}
              onCancelRename={props.onCancelRename}
              onContextMenu={(x, y) => props.onContextMenu(tab.id, x, y)}
            />
          ))}
        </div>
      )}
    </div>
  )
}
