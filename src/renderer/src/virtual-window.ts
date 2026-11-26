export type WindowRange = { first: number; last: number }

/**
 * 计算可见行窗口。把「滚动位置 → 该渲染哪几行」抽成纯函数，
 * 面板只负责渲染，边界（顶部/底部/空列表）全部由这里决定，便于单测。
 */
export function computeWindow(params: {
  rowCount: number
  scrollTop: number
  viewportHeight: number
  rowHeight: number
  overscan?: number
}): WindowRange {
  const { rowCount, scrollTop, viewportHeight, rowHeight } = params
  const overscan = params.overscan ?? 6
  if (rowCount <= 0 || rowHeight <= 0) return { first: 0, last: 0 }

  const safeScrollTop = Math.max(0, scrollTop)
  const safeViewport = Math.max(0, viewportHeight)

  const first = Math.max(0, Math.floor(safeScrollTop / rowHeight) - overscan)
  const last = Math.min(rowCount, Math.ceil((safeScrollTop + safeViewport) / rowHeight) + overscan)
  return { first, last: Math.max(first, last) }
}
