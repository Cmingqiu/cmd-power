import { describe, expect, it } from 'vitest'
import { FILE_PANEL_MAX_WIDTH, FILE_PANEL_MIN_WIDTH } from '../../src/shared/ipc'
import { clampFilePanelWidth, filePanelMaxWidth } from '../../src/renderer/src/file-panel-width'

describe('clampFilePanelWidth', () => {
  it('小于下限时取下限', () => {
    expect(clampFilePanelWidth(120, 1600)).toBe(FILE_PANEL_MIN_WIDTH)
  })

  it('大于固定上限时取 1200', () => {
    expect(clampFilePanelWidth(2000, 2400)).toBe(FILE_PANEL_MAX_WIDTH)
  })

  it('视口 60% 比固定上限更小时取视口 60%', () => {
    expect(clampFilePanelWidth(800, 1000)).toBe(600)
  })

  it('正常值原样返回', () => {
    expect(clampFilePanelWidth(420, 1600)).toBe(420)
  })

  it('视口窄到 60% 小于下限时退回下限，不产生上下限倒置', () => {
    expect(filePanelMaxWidth(300)).toBe(FILE_PANEL_MIN_WIDTH)
    expect(clampFilePanelWidth(400, 300)).toBe(FILE_PANEL_MIN_WIDTH)
  })

  it('可用宽度不大时给终端留 360px，而不是按 60% 把终端压没', () => {
    expect(filePanelMaxWidth(800)).toBe(440)
    expect(clampFilePanelWidth(600, 800)).toBe(440)
  })
})
