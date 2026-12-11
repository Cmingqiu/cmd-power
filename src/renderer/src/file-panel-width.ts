import { FILE_PANEL_MAX_WIDTH, FILE_PANEL_MIN_WIDTH } from '../../shared/ipc'

/**
 * 面板宽度的上限：不超过固定上限（480），且**不超过工作区宽度的一半**，
 * 保证终端始终至少与面板等宽。窄到下限也放不下时退回下限，避免上下限倒置后夹取结果不可预测。
 */
export function filePanelMaxWidth(availableWidth: number): number {
  const byHalf = Math.floor(availableWidth / 2)
  return Math.max(FILE_PANEL_MIN_WIDTH, Math.min(FILE_PANEL_MAX_WIDTH, byHalf))
}

/** 把任意宽度夹进「220 ~ min(480, 可用宽度一半)」，拖动、键盘与设置值共用。 */
export function clampFilePanelWidth(width: number, availableWidth: number): number {
  return Math.min(filePanelMaxWidth(availableWidth), Math.max(FILE_PANEL_MIN_WIDTH, width))
}
