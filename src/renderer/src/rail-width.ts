import { RAIL_MAX_WIDTH, RAIL_MIN_WIDTH } from '../../shared/ipc'

/** 会话栏宽度夹取：拖动、键盘与设置值共用；窗口宽度不参与（会话栏有固定上下限）。 */
export function clampRailWidth(width: number): number {
  return Math.min(RAIL_MAX_WIDTH, Math.max(RAIL_MIN_WIDTH, Math.round(width)))
}
