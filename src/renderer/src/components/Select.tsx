import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { createPortal } from 'react-dom'

export type SelectOption<T extends string = string> = {
  value: T
  label: string
  disabled?: boolean
}

type SelectProps<T extends string> = {
  value: T
  options: readonly SelectOption<T>[]
  onChange: (value: T) => void
  label?: string
  ariaLabel?: string
  disabled?: boolean
  testId?: string
}

type MenuPosition = {
  left: number
  top: number
  width: number
  maxHeight: number
  placement: 'above' | 'below'
}

const MENU_GAP = 6
const VIEWPORT_PAD = 12
const MENU_VIEWPORT_MAX = 260

function firstEnabledIndex<T extends string>(options: readonly SelectOption<T>[]): number {
  return options.findIndex((option) => !option.disabled)
}

function nextEnabledIndex<T extends string>(
  options: readonly SelectOption<T>[],
  from: number,
  step: 1 | -1,
): number {
  if (options.length === 0) return -1
  let index = from < 0 ? (step > 0 ? options.length - 1 : 0) : from
  for (let visited = 0; visited < options.length; visited++) {
    index = (index + step + options.length) % options.length
    if (!options[index]?.disabled) return index
  }
  return -1
}

/**
 * 统一选择控件：触发器保留焦点与键盘语义，浮层挂到 body 以免被弹框滚动区裁切。
 * 受控值由调用方持有，选中后只发送新值，不复制业务状态。
 */
export default function Select<T extends string>({
  value,
  options,
  onChange,
  label,
  ariaLabel,
  disabled = false,
  testId,
}: SelectProps<T>) {
  const id = useId()
  const labelId = `${id}-label`
  const listboxId = `${id}-listbox`
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const [position, setPosition] = useState<MenuPosition | null>(null)
  const selectedIndex = options.findIndex((option) => option.value === value)
  const current = selectedIndex >= 0 ? options[selectedIndex] : undefined

  const reposition = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      setOpen(false)
      setActiveIndex(-1)
      return
    }
    const viewportWidth = window.innerWidth
    const viewportHeight = window.innerHeight
    const width = Math.min(Math.max(rect.width, 148), Math.max(120, viewportWidth - VIEWPORT_PAD * 2))
    const contentHeight = menuRef.current?.scrollHeight ?? Math.min(MENU_VIEWPORT_MAX, options.length * 32 + 10)
    const needed = Math.min(contentHeight, MENU_VIEWPORT_MAX)
    const roomBelow = viewportHeight - rect.bottom - MENU_GAP - VIEWPORT_PAD
    const roomAbove = rect.top - MENU_GAP - VIEWPORT_PAD
    const placement = roomBelow >= needed || roomBelow >= roomAbove ? 'below' : 'above'
    const maxHeight = Math.min(MENU_VIEWPORT_MAX, Math.max(72, placement === 'below' ? roomBelow : roomAbove))
    const menuHeight = Math.min(needed, maxHeight)
    const left = Math.max(VIEWPORT_PAD, Math.min(rect.left, viewportWidth - VIEWPORT_PAD - width))
    const top =
      placement === 'below' ? rect.bottom + MENU_GAP : Math.max(VIEWPORT_PAD, rect.top - MENU_GAP - menuHeight)
    setPosition({ left, top, width, maxHeight, placement })
  }, [options.length])

  useLayoutEffect(() => {
    if (open) reposition()
  }, [open, reposition])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing) return
      // 捕获阶段拦下 Esc，避免关闭弹框而不是只收起当前下拉。
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      setActiveIndex(-1)
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      setOpen(false)
      setActiveIndex(-1)
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('resize', reposition)
    window.addEventListener('scroll', reposition, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('resize', reposition)
      window.removeEventListener('scroll', reposition, true)
    }
  }, [open, reposition])

  useEffect(() => {
    if (!open || activeIndex < 0) return
    menuRef.current
      ?.querySelector<HTMLElement>(`[role="option"][data-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [open, activeIndex])

  const openMenu = (initialIndex?: number): void => {
    if (disabled) return
    const trigger = triggerRef.current
    if (trigger) {
      const rect = trigger.getBoundingClientRect()
      setPosition({
        left: rect.left,
        top: rect.bottom + MENU_GAP,
        width: Math.max(rect.width, 148),
        maxHeight: MENU_VIEWPORT_MAX,
        placement: 'below',
      })
    }
    const selected = options[selectedIndex]
    const fallback = selected && !selected.disabled ? selectedIndex : firstEnabledIndex(options)
    setActiveIndex(initialIndex ?? fallback)
    setOpen(true)
  }

  const closeMenu = (): void => {
    setOpen(false)
    setActiveIndex(-1)
  }

  const commit = (next: T): void => {
    closeMenu()
    onChange(next)
    triggerRef.current?.focus()
  }

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    if (disabled) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) {
        openMenu()
        return
      }
      setActiveIndex((currentIndex) =>
        nextEnabledIndex(options, currentIndex, event.key === 'ArrowDown' ? 1 : -1),
      )
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      if (!open) return
      event.preventDefault()
      setActiveIndex(
        event.key === 'Home' ? firstEnabledIndex(options) : nextEnabledIndex(options, -1, -1),
      )
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (!open) {
        openMenu()
        return
      }
      const active = activeIndex >= 0 ? options[activeIndex] : undefined
      if (active && !active.disabled) commit(active.value)
      return
    }
    if (event.key === 'Tab' && open) closeMenu()
  }

  const optionId = (index: number): string => `${id}-option-${index}`

  const control = (
    <div className="select">
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        className="select__trigger"
        aria-label={label ? undefined : ariaLabel}
        aria-labelledby={label ? labelId : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={open && activeIndex >= 0 ? optionId(activeIndex) : undefined}
        data-value={value}
        data-testid={testId}
        disabled={disabled}
        onClick={() => (open ? closeMenu() : openMenu())}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="select__value">{current?.label ?? ''}</span>
        <svg className="select__chevron" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open &&
        position &&
        createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            className="select__menu"
            role="listbox"
            aria-labelledby={label ? labelId : undefined}
            aria-label={label ? undefined : ariaLabel}
            data-placement={position.placement}
            style={{
              left: position.left,
              top: position.top,
              width: position.width,
              maxHeight: position.maxHeight,
            }}
          >
            {options.map((option, index) => (
              <div
                key={option.value}
                id={optionId(index)}
                role="option"
                data-index={index}
                className={[
                  'select__option',
                  index === activeIndex ? 'select__option--active' : '',
                  option.value === value ? 'select__option--selected' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                aria-selected={option.value === value}
                aria-disabled={option.disabled || undefined}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => {
                  if (!option.disabled) setActiveIndex(index)
                }}
                onClick={() => {
                  if (!option.disabled) commit(option.value)
                }}
              >
                <span className="select__option-label">{option.label}</span>
                {option.value === value && (
                  <svg className="select__check" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                    <path d="M5 12.5l4.5 4.5L19 7.5" />
                  </svg>
                )}
              </div>
            ))}
          </div>,
          document.body,
        )}
    </div>
  )

  if (!label) return control
  return (
    <div className="select-field">
      <span id={labelId} className="select-field__label">
        {label}
      </span>
      {control}
    </div>
  )
}
