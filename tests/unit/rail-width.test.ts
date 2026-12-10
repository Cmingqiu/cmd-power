import { describe, expect, it } from 'vitest'
import { RAIL_MAX_WIDTH, RAIL_MIN_WIDTH } from '../../src/shared/ipc'
import { clampRailWidth } from '../../src/renderer/src/rail-width'

describe('clampRailWidth', () => {
  it('小于下限时取 220', () => {
    expect(clampRailWidth(120)).toBe(RAIL_MIN_WIDTH)
  })

  it('大于上限时取 320', () => {
    expect(clampRailWidth(800)).toBe(RAIL_MAX_WIDTH)
  })

  it('正常值原样返回并取整', () => {
    expect(clampRailWidth(300)).toBe(300)
    expect(clampRailWidth(287.6)).toBe(288)
  })
})
