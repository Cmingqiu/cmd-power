import { FILE_PANEL_MAX_WIDTH, FILE_PANEL_MIN_WIDTH } from '../../shared/ipc'

/**
 * 面板宽度的实际上限：不超过窗口 60%，也不超过 1200。
 * 窗口窄到 60% 小于下限时退回下限，避免上下限倒置后夹取结果不可预测。
 */
export function filePanelMaxWidth(viewportWidth: number): number {
  const byViewport = Math.floor(viewportWidth * 0.6)
  return Math.max(FILE_PANEL_MIN_WIDTH, Math.min(FILE_PANEL_MAX_WIDTH, byViewport))
}

/** 把任意宽度夹进「220 ~ min(60% 视口宽, 1200)」，拖动、键盘与设置值共用。 */
export function clampFilePanelWidth(width: number, viewportWidth: number): number {
  return Math.min(filePanelMaxWidth(viewportWidth), Math.max(FILE_PANEL_MIN_WIDTH, width))
}
