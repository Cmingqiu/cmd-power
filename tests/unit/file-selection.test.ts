import { describe, expect, it } from 'vitest'
import {
  applySelectGesture,
  EMPTY_SELECTION,
  normalizeDeleteTargets,
  pruneMissingSelected,
  renameSelected,
  selectionFromEntries,
  withoutSelected,
} from '../../src/renderer/src/files/selection'
import type { TreeEntry } from '../../src/renderer/src/files/source'

function entry(path: string, type: TreeEntry['type'] = 'file'): TreeEntry {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  return { name, path, type, isHidden: name.startsWith('.') }
}

const a = entry('/r/a.txt')
const b = entry('/r/b.txt')
const c = entry('/r/c.txt')
const d = entry('/r/d.txt')

function paths(selection: ReturnType<typeof selectionFromEntries>): string[] {
  return [...selection.entries.keys()]
}

describe('selectionFromEntries', () => {
  it('只保留确实在集合里的锚点', () => {
    expect(selectionFromEntries([a, b], b.path).anchor).toBe(b.path)
    expect(selectionFromEntries([a, b], c.path).anchor).toBeUndefined()
    expect(selectionFromEntries([], a.path).anchor).toBeUndefined()
  })
})

describe('applySelectGesture', () => {
  it('普通单击只保留该行并重设锚点', () => {
    const current = selectionFromEntries([a, b], a.path)
    const next = applySelectGesture(current, c, 'single', [a, b, c])
    expect(paths(next)).toEqual([c.path])
    expect(next.anchor).toBe(c.path)
  })

  it('Ctrl 切换增删并把锚点更新为被点行（取消选中自己也一样）', () => {
    let current = applySelectGesture(EMPTY_SELECTION, a, 'toggle', [a, b, c])
    expect(paths(current)).toEqual([a.path])
    expect(current.anchor).toBe(a.path)

    current = applySelectGesture(current, b, 'toggle', [a, b, c])
    expect(paths(current)).toEqual([a.path, b.path])
    expect(current.anchor).toBe(b.path)

    current = applySelectGesture(current, a, 'toggle', [a, b, c])
    expect(paths(current)).toEqual([b.path])
    expect(current.anchor).toBe(a.path)
  })

  it('Shift 用锚点到目标的可见行序切片替换整个选择且锚点不动', () => {
    const visible = [a, b, c, d]
    let current = applySelectGesture(EMPTY_SELECTION, c, 'single', visible)
    current = applySelectGesture(current, a, 'range', visible)
    expect(paths(current)).toEqual([a.path, b.path, c.path])
    expect(current.anchor).toBe(c.path)

    current = applySelectGesture(current, d, 'range', visible)
    expect(paths(current)).toEqual([c.path, d.path])
    expect(current.anchor).toBe(c.path)

    const scattered = applySelectGesture(selectionFromEntries([a, d], a.path), c, 'range', visible)
    expect(paths(scattered)).toEqual([a.path, b.path, c.path])
  })

  it('锚点不可见或缺失时 Shift 退化为普通单击并重设锚点', () => {
    const hiddenAnchor = applySelectGesture(selectionFromEntries([b], b.path), c, 'range', [a, c])
    expect(paths(hiddenAnchor)).toEqual([c.path])
    expect(hiddenAnchor.anchor).toBe(c.path)

    const noAnchor = applySelectGesture(selectionFromEntries([b]), c, 'range', [a, b, c])
    expect(paths(noAnchor)).toEqual([c.path])
    expect(noAnchor.anchor).toBe(c.path)
  })
})

describe('withoutSelected', () => {
  it('移除命中路径，并在锚点消失时清掉锚点；未命中时原样返回', () => {
    const current = selectionFromEntries([a, b, c], b.path)
    const keepAnchor = withoutSelected(current, (path) => path === a.path)
    expect(paths(keepAnchor)).toEqual([b.path, c.path])
    expect(keepAnchor.anchor).toBe(b.path)

    const dropAnchor = withoutSelected(current, (path) => path === b.path)
    expect(paths(dropAnchor)).toEqual([a.path, c.path])
    expect(dropAnchor.anchor).toBeUndefined()

    expect(withoutSelected(current, () => false)).toBe(current)
  })
})

describe('pruneMissingSelected', () => {
  it('只移除父目录重读成功且确认不存在的已选项', () => {
    const current = selectionFromEntries([a, b, c], a.path)
    const next = pruneMissingSelected(current, new Set(['/r']), new Set([a.path, c.path]), '/r')
    expect(paths(next)).toEqual([a.path, c.path])
    expect(next.anchor).toBe(a.path)
  })

  it('父目录没读或读取失败时保留选中', () => {
    const current = selectionFromEntries([a, b], a.path)
    expect(pruneMissingSelected(current, new Set(), new Set(), '/r')).toBe(current)
    expect(pruneMissingSelected(current, new Set(['/elsewhere']), new Set(), '/r')).toBe(current)
  })

  it('锚点被移除时清掉锚点', () => {
    const current = selectionFromEntries([a, b], b.path)
    const next = pruneMissingSelected(current, new Set(['/r']), new Set([a.path]), '/r')
    expect(paths(next)).toEqual([a.path])
    expect(next.anchor).toBeUndefined()
  })
})

describe('renameSelected', () => {
  it('已选路径与锚点跟随新路径', () => {
    const current = selectionFromEntries([a, b], a.path)
    const renamed = { ...a, name: 'renamed.txt', path: '/r/renamed.txt' }
    const next = renameSelected(current, a.path, renamed.path, renamed)
    expect(paths(next)).toEqual([b.path, renamed.path])
    expect(next.anchor).toBe(renamed.path)
    expect(next.entries.get(renamed.path)?.name).toBe('renamed.txt')
  })

  it('未选中 from 时原样返回', () => {
    const current = selectionFromEntries([a], a.path)
    expect(renameSelected(current, '/r/missing.txt', '/r/new.txt', entry('/r/new.txt'))).toBe(current)
  })
})

describe('normalizeDeleteTargets', () => {
  it('按传入的树序输出，并折叠被已选目录覆盖的后代', () => {
    const src = entry('/r/src', 'dir')
    const deep = entry('/r/src/deep', 'dir')
    const deepFile = entry('/r/src/deep/b.ts')
    const child = entry('/r/src/a.ts')
    const other = entry('/r/other.txt')
    const ordered = [src, deep, deepFile, child, other]
    const selected = [other, child, src, deepFile]

    expect(normalizeDeleteTargets(selected, ordered).map((item) => item.path)).toEqual([src.path, other.path])
  })

  it('只选后代而没选祖先时，后代自己就是目标', () => {
    const src = entry('/r/src', 'dir')
    const child = entry('/r/src/a.ts')
    const other = entry('/r/other.txt')
    expect(normalizeDeleteTargets([child], [src, child, other]).map((item) => item.path)).toEqual([child.path])
  })

  it('Windows 分隔符下不误伤同前缀的兄弟目录', () => {
    const dir = entry('C:\\work\\a', 'dir')
    const child = entry('C:\\work\\a\\b.txt')
    const sibling = entry('C:\\work\\ab\\c.txt')
    const ordered = [dir, child, sibling]

    expect(normalizeDeleteTargets([sibling, child, dir], ordered).map((item) => item.path)).toEqual([
      dir.path,
      sibling.path,
    ])
  })

  it('POSIX 文件名里的反斜杠是普通字符，不把兄弟当成后代', () => {
    const dir = entry('/r/a', 'dir')
    const sibling = entry('/r/a\\b')
    expect(normalizeDeleteTargets([sibling, dir], [dir, sibling], '/').map((item) => item.path)).toEqual([
      dir.path,
      sibling.path,
    ])
    expect(normalizeDeleteTargets([sibling, dir], [dir, sibling]).map((item) => item.path)).toEqual([
      dir.path,
      sibling.path,
    ])
  })

  it('链接/特殊项只删自己，不覆盖路径上的后代', () => {
    const link = entry('/r/link', 'other')
    const child = entry('/r/link/child.txt')
    expect(normalizeDeleteTargets([link, child], [link, child]).map((item) => item.path)).toEqual([
      link.path,
      child.path,
    ])
  })

  it('树序里没有的已选项仍按选择集合顺序输出', () => {
    const ghost = entry('/r/ghost.txt')
    expect(normalizeDeleteTargets([ghost], [])).toEqual([ghost])
  })
})
