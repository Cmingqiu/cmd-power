import { useCallback, useState } from 'react'
import { PromptDialog } from '../../dialogs'
import { groupsOf } from '../../tabs'
import type { Tab } from '../../tabs'
import BrandLockup from '../BrandLockup'
import Menu from '../Menu'
import GroupBlock from './GroupBlock'

type Props = {
  tabs: readonly Tab[]
  activeId?: string
  collapsed: boolean
  /** 按分组名记录的折叠状态；未出现的分组视为展开。 */
  collapsedGroups: Record<string, boolean>
  onActivate: (id: string) => void
  onClose: (id: string) => void
  onRename: (id: string, title: string) => void
  onSetGroup: (id: string, group: string) => void
  onToggleGroup: (name: string) => void
  onNew: () => void
}

type ContextMenuState = {
  tabId: string
  x: number
  y: number
}

/**
 * 会话栏：品牌头 + 按分组聚合的会话行。
 * 收起仍是整列隐藏（T8 改成 56px 窄条）；分组折叠状态由上层持有并落盘。
 */
export default function Rail(props: Props) {
  const groups = groupsOf({ tabs: props.tabs, activeId: props.activeId })
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [movingId, setMovingId] = useState<string | null>(null)
  const [menu, setMenu] = useState<ContextMenuState | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])

  const movingTab = movingId ? props.tabs.find((tab) => tab.id === movingId) : undefined

  const commitRename = (id: string, value: string): void => {
    const title = value.trim()
    if (title) props.onRename(id, title)
    setRenamingId(null)
  }

  const menuItems = menu
    ? [
        { label: '重命名', onSelect: () => setRenamingId(menu.tabId) },
        { label: '移动到分组…', onSelect: () => setMovingId(menu.tabId) },
        { label: '关闭', onSelect: () => props.onClose(menu.tabId) },
      ]
    : []

  return (
    <>
      <aside id="sessions-sidebar" className="rail" aria-label="会话栏" data-testid="rail" hidden={props.collapsed}>
        <div className="rail__head">
          <BrandLockup />
          <button
            type="button"
            className="rail__new"
            data-testid="rail-new"
            aria-label="新建会话"
            title="新建会话"
            onClick={props.onNew}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
        </div>

        <div className="rail__scroll" role="tablist" aria-label="会话" aria-orientation="vertical">
          {groups.map((group) => (
            <GroupBlock
              key={group.name}
              group={group}
              collapsed={Boolean(props.collapsedGroups[group.name])}
              activeId={props.activeId}
              renamingId={renamingId}
              onToggle={() => props.onToggleGroup(group.name)}
              onActivate={props.onActivate}
              onClose={props.onClose}
              onCommitRename={commitRename}
              onStartRename={setRenamingId}
              onCancelRename={() => setRenamingId(null)}
              onContextMenu={(tabId, x, y) => setMenu({ tabId, x, y })}
            />
          ))}
          {groups.length === 0 && <p className="rail__empty">没有打开的会话</p>}
        </div>
      </aside>

      {menu && <Menu x={menu.x} y={menu.y} items={menuItems} onClose={closeMenu} />}

      {movingTab && (
        <PromptDialog
          title="移动到分组"
          label="分组"
          initialValue={movingTab.group}
          confirmText="移动"
          onSubmit={(value) => {
            const group = value.trim()
            if (group) props.onSetGroup(movingTab.id, group)
            setMovingId(null)
          }}
          onCancel={() => setMovingId(null)}
        />
      )}
    </>
  )
}
