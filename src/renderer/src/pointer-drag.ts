import type { PointerEvent as ReactPointerEvent } from 'react'

/** 挂在 window 上的拖动监听：拖出细窄的分隔条、指针捕获丢失后仍能收到移动与抬起。 */
export type PointerDragListeners = {
  move: (event: PointerEvent) => void
  end: (event: PointerEvent) => void
}

type ListenerRef = { current: PointerDragListeners | null }

/** 宽度随指针右移变化的方向：会话栏向右变宽（+1），文件面板向左变宽（-1）。 */
export type DragDirection = 1 | -1

export type PointerDragOptions = {
  direction: DragDirection
  startWidth: number
  clamp: (width: number) => number
  /** 拖动中的预览：每帧最多一次，只改本地状态。 */
  preview: (width: number) => void
  /** 松手后的落定：夹取并写盘。 */
  commit: (width: number) => void
}

export function detachPointerDrag(ref: ListenerRef): void {
  const listeners = ref.current
  if (!listeners) return
  window.removeEventListener('pointermove', listeners.move)
  window.removeEventListener('pointerup', listeners.end)
  window.removeEventListener('pointercancel', listeners.end)
  ref.current = null
}

/**
 * 分隔条指针拖动：监听挂在 window 上而不是靠指针捕获——捕获在合成输入下可能丢，
 * 指针离开几像素宽的分隔条后就会失去后续事件。预览按帧合并，松手才提交。
 */
export function startPointerDrag(
  event: ReactPointerEvent<HTMLDivElement>,
  options: PointerDragOptions,
  ref: ListenerRef,
): void {
  event.preventDefault()
  event.currentTarget.focus()
  // 前一段拖动若没收到抬起（例如连点），先清掉它的监听，避免两组监听同时改宽度。
  detachPointerDrag(ref)

  let frame = 0
  let pending = options.startWidth
  const { pointerId, clientX } = event

  const move = (moveEvent: PointerEvent): void => {
    if (moveEvent.pointerId !== pointerId) return
    pending = options.clamp(options.startWidth + (moveEvent.clientX - clientX) * options.direction)
    if (frame !== 0) return
    frame = window.requestAnimationFrame(() => {
      frame = 0
      options.preview(pending)
    })
  }

  const end = (endEvent: PointerEvent): void => {
    if (endEvent.pointerId !== pointerId) return
    detachPointerDrag(ref)
    if (frame !== 0) {
      window.cancelAnimationFrame(frame)
      frame = 0
    }
    options.commit(pending)
  }

  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
  ref.current = { move, end }
}
