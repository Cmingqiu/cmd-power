import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CloseIcon } from './shell/WindowControls'

type DialogShellProps = {
  title: string
  /** 可见标题与读屏名称不同时单独给出，避免为了图标关闭键改掉既有可访问名称。 */
  ariaLabel?: string
  narrow?: boolean
  className?: string
  bodyClassName?: string
  headerActions?: ReactNode
  footer?: ReactNode
  /** 保存进行中等不能离开的流程里禁用头部关闭键；Esc 仍由调用方按同一状态拒绝。 */
  closeDisabled?: boolean
  /** 默认不响应遮罩点击（防误触）；只有需要把遮罩点击视为取消的弹框才显式开启。 */
  closeOnBackdrop?: boolean
  onClose: () => void
  children: ReactNode
}

type Layer = { close: () => void }

// 可能是父弹框里再打开确认框，Esc 只能关掉最后打开的一层。
const stack: Layer[] = []
let listening = false

function onDocumentKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
  const top = stack[stack.length - 1]
  if (!top) return
  event.preventDefault()
  event.stopPropagation()
  top.close()
}

function ensureListener(): void {
  if (listening) return
  document.addEventListener('keydown', onDocumentKeyDown, true)
  listening = true
}

function removeLayer(entry: Layer): void {
  const index = stack.indexOf(entry)
  if (index >= 0) stack.splice(index, 1)
  if (stack.length === 0 && listening) {
    document.removeEventListener('keydown', onDocumentKeyDown, true)
    listening = false
  }
}

/**
 * 所有弹框共用的遮罩、悬浮面板、固定头部与 Esc 栈。
 * 挂到 body：磨砂与 fixed 遮罩不能被带 backdrop-filter 的侧栏包含块裁住。
 */
export default function DialogShell(props: DialogShellProps) {
  const {
    title,
    ariaLabel,
    narrow,
    className,
    bodyClassName,
    headerActions,
    footer,
    closeDisabled,
    closeOnBackdrop,
    onClose,
    children,
  } = props
  const backdropRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    const entry: Layer = { close: () => onCloseRef.current() }
    stack.push(entry)
    ensureListener()
    if (backdropRef.current) backdropRef.current.style.zIndex = String(100 + stack.length - 1)
    return () => removeLayer(entry)
  }, [])

  const classes = ['dialog', narrow ? 'dialog--narrow' : '', className ?? ''].filter(Boolean).join(' ')
  const bodyClasses = ['dialog__body', bodyClassName ?? ''].filter(Boolean).join(' ')

  return createPortal(
    <div
      ref={backdropRef}
      className="dialog-backdrop"
      role="dialog"
      aria-label={ariaLabel ?? title}
      onMouseDown={(event) => {
        if (closeOnBackdrop && event.target === event.currentTarget && !closeDisabled) onClose()
      }}
    >
      <div className={classes}>
        <header className="dialog__header">
          <h2>{title}</h2>
          <div className="dialog__header-end">
            {headerActions && <div className="dialog__header-actions">{headerActions}</div>}
            <kbd className="dialog__esc" aria-hidden="true">
              Esc
            </kbd>
            <button
              type="button"
              className="wincontrols__btn wincontrols__btn--close dialog__close"
              aria-label="关闭"
              disabled={closeDisabled}
              onClick={onClose}
            >
              <CloseIcon />
            </button>
          </div>
        </header>
        <div className={bodyClasses}>{children}</div>
        {footer && <footer className="dialog__footer">{footer}</footer>}
      </div>
    </div>,
    document.body,
  )
}
