import { describe, expect, it } from 'vitest'
import type { UiSize } from '../../src/shared/ipc'
import { treeBranchForRow, treeBranchMode, treeGuidesForRow, treeRowHeight } from '../../src/renderer/src/files/tree-guides'

describe('treeRowHeight', () => {
  it.each([
    ['small', 24],
    ['medium', 28],
    ['large', 31],
  ] as const)('%s 档使用真实行高', (uiSize, expected) => {
    expect(treeRowHeight(uiSize)).toBe(expected)
  })
})

describe('treeGuidesForRow', () => {
  it('顶层叶子行不画引导线', () => {
    expect(treeGuidesForRow(0, 'small', false)).toEqual([])
  })

  it('展开的顶层目录只画从箭头槽下沿到行底的线尾', () => {
    expect(treeGuidesForRow(0, 'small', true)).toEqual([{ left: 14, top: 18 }])
  })

  it('后代行给每个祖先画贯穿整行的列，不为自己多画线', () => {
    expect(treeGuidesForRow(2, 'small', false)).toEqual([
      { left: 14, top: 0 },
      { left: 28, top: 0 },
    ])
  })

  it('有可见后代的目录在祖先列之后追加自己的线尾', () => {
    expect(treeGuidesForRow(2, 'small', true)).toEqual([
      { left: 14, top: 0 },
      { left: 28, top: 0 },
      { left: 42, top: 18 },
    ])
  })

  it.each<UiSize>(['small', 'medium', 'large'])('%s 档按箭头中心对齐且线尾从箭头槽下沿开始', (uiSize) => {
    const expected = {
      small: { columns: [14, 28, 42], tailTop: 18 },
      medium: { columns: [15, 29, 43], tailTop: 21 },
      large: { columns: [16, 30, 44], tailTop: 23.5 },
    }[uiSize]

    expect(treeGuidesForRow(2, uiSize, true)).toEqual([
      { left: expected.columns[0], top: 0 },
      { left: expected.columns[1], top: 0 },
      { left: expected.columns[2], top: expected.tailTop },
    ])
    expect(treeGuidesForRow(2, uiSize, false)).toEqual([
      { left: expected.columns[0], top: 0 },
      { left: expected.columns[1], top: 0 },
    ])
  })
})

describe('treeBranchForRow', () => {
  it.each<UiSize>(['small', 'medium', 'large'])('%s 档顶层行没有横向指引', (uiSize) => {
    expect(treeBranchForRow(0, uiSize)).toBeUndefined()
  })

  it.each<UiSize>(['small', 'medium', 'large'])('%s 档从直接父列画到图标左侧 4px 处', (uiSize) => {
    const expected = {
      small: { top: 12, width: 22, parentColumns: [14, 28, 42] },
      medium: { top: 14, width: 23, parentColumns: [15, 29, 43] },
      large: { top: 15.5, width: 24, parentColumns: [16, 30, 44] },
    }[uiSize]

    for (const depth of [1, 2, 3]) {
      expect(treeBranchForRow(depth, uiSize)).toEqual({
        left: expected.parentColumns[depth - 1],
        top: expected.top,
        width: expected.width,
      })
    }
  })
})

describe('treeBranchMode', () => {
  it('顶层文件没有父列，不画横向指引', () => {
    expect(treeBranchMode(0, false, undefined)).toBe('none')
  })

  it('目录行永远不画横向指引', () => {
    expect(treeBranchMode(2, true, 2)).toBe('none')
    expect(treeBranchMode(2, true, undefined)).toBe('none')
  })

  it('同一父目录下非末尾的文件使用普通 T 形横线', () => {
    expect(treeBranchMode(3, false, 3)).toBe('plain')
  })

  it('父目录最后一个可见直接子项是文件时用圆角收尾', () => {
    expect(treeBranchMode(3, false, 2)).toBe('elbow')
    expect(treeBranchMode(2, false, undefined)).toBe('elbow')
  })
})
