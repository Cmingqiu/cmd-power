import { describe, expect, it } from 'vitest'
import { FILE_PANEL_MAX_WIDTH, FILE_PANEL_MIN_WIDTH } from '../../src/shared/ipc'
import { clampFilePanelWidth, filePanelMaxWidth } from '../../src/renderer/src/file-panel-width'

describe('clampFilePanelWidth', () => {
  it('小于下限时取下限', () => {
    expect(clampFilePanelWidth(120, 1600)).toBe(FILE_PANEL_MIN_WIDTH)
  })

  it('大于固定上限时取 480', () => {
    expect(clampFilePanelWidth(2000, 2400)).toBe(FILE_PANEL_MAX_WIDTH)
  })

  it('工作区一半比固定上限更小时取一半', () => {
    expect(clampFilePanelWidth(400, 700)).toBe(350)
  })

  it('正常值原样返回', () => {
    expect(clampFilePanelWidth(420, 1600)).toBe(420)
  })

  it('工作区窄到一半小于下限时退回下限，不产生上下限倒置', () => {
    expect(filePanelMaxWidth(300)).toBe(FILE_PANEL_MIN_WIDTH)
    expect(clampFilePanelWidth(400, 300)).toBe(FILE_PANEL_MIN_WIDTH)
  })

  it('始终给终端留下至少与面板等宽的宽度', () => {
    expect(filePanelMaxWidth(800)).toBe(400)
    expect(clampFilePanelWidth(600, 800)).toBe(400)
    expect(filePanelMaxWidth(1200)).toBe(FILE_PANEL_MAX_WIDTH)
  })
})
