import { FILE_PANEL_MAX_WIDTH, FILE_PANEL_MIN_WIDTH } from '../../shared/ipc'

/**
 * 面板拉宽时至少给终端留下的宽度：侧栏占掉一列后，只按 60% 夹取会在大面板 + 窄窗口下
 * 把终端压到几十像素，命令与提示都没法读。
 */
export const FILE_PANEL_TERMINAL_MIN_WIDTH = 360

/**
 * 面板宽度的实际上限：不超过可用宽度（工作区，已扣掉会话栏）的 60%、不超过 1200，
 * 且给终端留出下限。窄到下限也放不下时退回下限，避免上下限倒置后夹取结果不可预测。
 */
export function filePanelMaxWidth(availableWidth: number): number {
  const byAvailable = Math.floor(availableWidth * 0.6)
  const byTerminal = Math.floor(availableWidth) - FILE_PANEL_TERMINAL_MIN_WIDTH
  return Math.max(FILE_PANEL_MIN_WIDTH, Math.min(FILE_PANEL_MAX_WIDTH, byAvailable, byTerminal))
}

/** 把任意宽度夹进「220 ~ min(可用宽度 60%, 1200, 可用宽度 - 360)」，拖动、键盘与设置值共用。 */
export function clampFilePanelWidth(width: number, availableWidth: number): number {
  return Math.min(filePanelMaxWidth(availableWidth), Math.max(FILE_PANEL_MIN_WIDTH, width))
}
