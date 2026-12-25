import type { UiSize } from '../../../shared/ipc'

export const TREE_INDENT = 14
export const TREE_PADDING_LEFT = 8

export type TreeGuide = { left: number; top: number }
export type TreeBranchGuide = { left: number; top: number; width: number }
export type TreeBranchMode = 'none' | 'plain' | 'elbow'

// 与 tokens.css 的行高、箭头槽及 files.css 的 flex gap 一致：虚拟滚动需要数值。
const ROW_HEIGHT: Record<UiSize, number> = { small: 24, medium: 28, large: 31 }
const CARET_SLOT_WIDTH: Record<UiSize, number> = { small: 12, medium: 14, large: 16 }
const ROW_GAP = 6
const ICON_CLEARANCE = 4

function columnLeft(level: number, uiSize: UiSize): number {
  return TREE_PADDING_LEFT + level * TREE_INDENT + CARET_SLOT_WIDTH[uiSize] / 2
}

export function treeRowHeight(uiSize: UiSize): number {
  return ROW_HEIGHT[uiSize]
}

/**
 * 一行里的引导线：每个祖先一列贯穿整行；有可见后代的目录再追加自己的线尾，
 * 从展开箭头槽下沿起到行底，与第一个后代行的整高列无缝相接。
 */
export function treeGuidesForRow(
  depth: number,
  uiSize: UiSize,
  hasVisibleDescendants: boolean,
): TreeGuide[] {
  const guides = Array.from({ length: depth }, (_, level) => ({ left: columnLeft(level, uiSize), top: 0 }))
  if (hasVisibleDescendants) {
    guides.push({
      left: columnLeft(depth, uiSize),
      top: (ROW_HEIGHT[uiSize] + CARET_SLOT_WIDTH[uiSize]) / 2,
    })
  }
  return guides
}

/** 非目录行从直接父列到图标左侧的横向指引；顶层没有父列。 */
export function treeBranchForRow(depth: number, uiSize: UiSize): TreeBranchGuide | undefined {
  if (depth === 0) return undefined
  const left = columnLeft(depth - 1, uiSize)
  const iconLeft =
    TREE_PADDING_LEFT + depth * TREE_INDENT + CARET_SLOT_WIDTH[uiSize] + ROW_GAP
  return {
    left,
    top: ROW_HEIGHT[uiSize] / 2,
    width: iconLeft - ICON_CLEARANCE - left,
  }
}

/** 目录不画横线；非目录行只在它是父目录最后一个可见直接子项时圆角收尾。 */
export function treeBranchMode(depth: number, isDir: boolean, nextDepth: number | undefined): TreeBranchMode {
  if (depth === 0 || isDir) return 'none'
  return nextDepth === undefined || nextDepth < depth ? 'elbow' : 'plain'
}
