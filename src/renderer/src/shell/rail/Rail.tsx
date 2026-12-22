import { useCallback, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { RAIL_MAX_WIDTH, RAIL_MIN_WIDTH } from '../../../../shared/ipc'
import { PromptDialog } from '../../dialogs'
import { groupsOf } from '../../tabs'
import type { Tab } from '../../tabs'
import BrandMark from '../BrandMark'
import BrandLockup from '../BrandLockup'
import Menu from '../Menu'
import { useToggleMaximizeOnDoubleClick } from '../useToggleMaximizeOnDoubleClick'
import GroupBlock from './GroupBlock'

type Props = {
  tabs: readonly Tab[]
  activeId?: string
  collapsed: boolean
  /** 按分组名记录的折叠状态；未出现的分组视为展开。 */
  collapsedGroups: Record<string, boolean>
  /** 展开态宽度（像素）；收起时由 CSS 固定为 56px，不写行内宽度。 */
  width: number
  onActivate: (id: string) => void
  onClose: (id: string) => void
  onRename: (id: string, title: string) => void
  onSetGroup: (id: string, group: string) => void
  onToggleGroup: (name: string) => void
  onNew: () => void
  /** 收起 / 展开会话栏；按钮留在栏底，收起后仍能展开。 */
  onToggleCollapsed: () => void
  onSettings: () => void
  onHosts: () => void
  onResizeStart: (event: ReactPointerEvent<HTMLDivElement>) => void
  onResizeKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void
  onResizeReset: () => void
}

type ContextMenuState = {
  tabId: string
  x: number
  y: number
}

/**
 * 会话栏：品牌头 + 按分组聚合的会话行 + 栏底工具行。
 * 收起时内容整列移除、只保留 56px 窄条（顶部无字品牌标 + 栏底工具图标）；底部按钮常驻，收起后靠它再展开。
 * 右缘分隔条可拖动改宽，宽度由 App 的 settings.railWidth 持有并写盘。
 */
export default function Rail(props: Props) {
  const groups = groupsOf({ tabs: props.tabs, activeId: props.activeId })
  const onHeadDoubleClick = useToggleMaximizeOnDoubleClick()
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
    <div
      className="rail-column"
      data-collapsed={props.collapsed ? 'true' : undefined}
      style={props.collapsed ? undefined : { width: props.width }}
    >
      {props.collapsed && (
        <div className="rail__collapsed-head" onDoubleClick={onHeadDoubleClick}>
          <BrandMark crop label="cmdpower" idPrefix="rail-brand-mark" />
        </div>
      )}
      <aside id="sessions-sidebar" className="rail" aria-label="会话栏" data-testid="rail" hidden={props.collapsed}>
        <div className="rail__head" onDoubleClick={onHeadDoubleClick}>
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

      <div className="rail__foot">
        <button
          type="button"
          className="rail__foot-btn"
          data-testid="rail-collapse"
          aria-label={props.collapsed ? '展开会话栏' : '收起会话栏'}
          aria-expanded={!props.collapsed}
          aria-controls="sessions-sidebar"
          title={props.collapsed ? '展开会话栏 (Ctrl+Shift+B)' : '收起会话栏 (Ctrl+Shift+B)'}
          onClick={props.onToggleCollapsed}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <rect x="3" y="3" width="18" height="18" rx="3" />
            <path d="M9.5 3v18" />
          </svg>
        </button>
        <button
          type="button"
          className="rail__foot-btn"
          data-testid="rail-settings"
          aria-label="设置"
          title="设置"
          onClick={props.onSettings}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1.08 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
        <button
          type="button"
          className="rail__foot-btn"
          data-testid="rail-hosts"
          aria-label="主机"
          title="主机"
          onClick={props.onHosts}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <rect x="3" y="4" width="18" height="7" rx="2" />
            <rect x="3" y="13" width="18" height="7" rx="2" />
            <path d="M7 7.5h.01M7 16.5h.01" />
          </svg>
        </button>
      </div>

      {/* 展开态才可拖宽：窄条宽度固定，没有可调区间。 */}
      {!props.collapsed && (
        <div
          className="rail__resize"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整会话栏宽度"
          aria-valuenow={Math.round(props.width)}
          aria-valuemin={RAIL_MIN_WIDTH}
          aria-valuemax={RAIL_MAX_WIDTH}
          tabIndex={0}
          onPointerDown={props.onResizeStart}
          onDoubleClick={props.onResizeReset}
          onKeyDown={props.onResizeKeyDown}
        />
      )}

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
    </div>
  )
}
