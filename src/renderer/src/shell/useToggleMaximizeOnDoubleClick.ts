import { useCallback } from 'react'
import type { MouseEvent } from 'react'
import { api } from '../api'

/** 拖拽区里的按钮/输入必须保持可点击，双击切换最大化只在空白处生效。 */
function isInteractive(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('button, a, input, select, textarea, [role="button"]') !== null
}

/**
 * 拖拽区双击切换最大化：`.ctxbar` 与 `.rail__head` 共用。
 *
 * `-webkit-app-region: drag` 的区域会吞掉所有指针事件（Electron custom-window-interactions），
 * 页面里的 dblclick 在拖拽区上通常收不到回调。Windows/macOS 上无边框窗口的拖拽区等价于系统
 * caption，双击最大化/还原由 OS 原生完成；本 handler 是「事件若被投递则兜底」的防御路径，
 * 不是主路径。真实鼠标双击属 R12 人工门禁（两块拖拽区各只切换一次、Aero Snap 后仍正确）。
 */
export function useToggleMaximizeOnDoubleClick(): (event: MouseEvent<HTMLElement>) => void {
  return useCallback((event: MouseEvent<HTMLElement>) => {
    if (isInteractive(event.target)) return
    void api.window.toggleMaximize().catch(() => {})
  }, [])
}
