import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'

export type MenuItem = {
  label: string
  /** 稳定的测试锚点：菜单项文字可能随状态变化（如隐藏文件开关），e2e 不应依赖它。 */
  testid?: string
  disabled?: boolean
  onSelect: () => void
}

type Props = {
  /** 视口坐标：来自触发菜单的 contextmenu 事件。 */
  x: number
  y: number
  items: readonly MenuItem[]
  onClose: () => void
  /** 状态条菜单从触发器上方展开；右键菜单保持贴着指针。 */
  placement?: 'cursor' | 'above'
}

/** 首帧测量前的贴边翻转估值；挂载后按实际尺寸定位。 */
const MENU_WIDTH = 176
const MENU_HEIGHT = 112

/**
 * 右键菜单：绝对定位在视口坐标上，Esc 与菜单外点击都关闭。
 * 挂在窗口而不是触发器上，右键位置贴着指针，滚出会话栏也不会被裁掉。
 */
export default function Menu({ x, y, items, onClose, placement = 'cursor' }: Props) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)

  useLayoutEffect(() => {
    const element = menuRef.current
    if (!element) return
    const rect = element.getBoundingClientRect()
    setSize({ width: rect.width, height: rect.height })
  }, [items.length])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      if (menuRef.current?.contains(event.target as Node)) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose])

  const width = size?.width ?? MENU_WIDTH
  const height = size?.height ?? MENU_HEIGHT
  const left = Math.max(8, Math.min(x, window.innerWidth - width - 8))
  const preferredTop = placement === 'above' ? y - height - 4 : y
  const top = Math.max(8, Math.min(preferredTop, window.innerHeight - height - 8))

  /** 上下键在菜单项之间循环移动焦点，保持与系统右键菜单一致的键盘习惯。 */
  const moveFocus = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const buttons = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])]
    const index = buttons.indexOf(event.currentTarget)
    const step = event.key === 'ArrowDown' ? 1 : -1
    buttons[(index + step + buttons.length) % buttons.length]?.focus()
  }

  return createPortal(
    <div ref={menuRef} className="menu" role="menu" style={{ left, top }}>
      {items.map((item, index) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          className="menu__item"
          data-testid={item.testid}
          autoFocus={index === items.findIndex((candidate) => !candidate.disabled)}
          disabled={item.disabled}
          onClick={() => {
            item.onSelect()
            onClose()
          }}
          onKeyDown={moveFocus}
        >
          {item.label}
        </button>
      ))}
    </div>,
    document.body,
  )
}
