import { describe, expect, it } from 'vitest'
import { computeWindow } from '../../src/renderer/src/virtual-window'

const base = { rowCount: 1000, viewportHeight: 240, rowHeight: 24, overscan: 4 }

describe('computeWindow', () => {
  it('顶部时从 0 开始，不产生负下标', () => {
    expect(computeWindow({ ...base, scrollTop: 0 })).toEqual({ first: 0, last: 14 })
  })

  it('中间时窗口随滚动位置平移，并带上 overscan', () => {
    // scrollTop 2400 → 首个可见行 100，overscan 4 → first 96；可见 10 行 → 110，再 +4 → 114
    expect(computeWindow({ ...base, scrollTop: 2400 })).toEqual({ first: 96, last: 114 })
  })

  it('底部时 last 不超过总行数', () => {
    const range = computeWindow({ ...base, scrollTop: 1000 * 24 })
    expect(range.last).toBe(1000)
    expect(range.first).toBeLessThanOrEqual(range.last)
  })

  it('空列表返回空区间', () => {
    expect(computeWindow({ ...base, rowCount: 0, scrollTop: 0 })).toEqual({ first: 0, last: 0 })
  })

  it('行高非法时返回空区间，不产生除零', () => {
    expect(computeWindow({ ...base, scrollTop: 0, rowHeight: 0 })).toEqual({ first: 0, last: 0 })
  })

  it('负滚动位置被夹到 0', () => {
    expect(computeWindow({ ...base, scrollTop: -100 })).toEqual({ first: 0, last: 14 })
  })
})
