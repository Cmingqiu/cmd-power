import { isAtOrUnder, parentOf } from './path'
import type { TreeEntry } from './source'

/**
 * 多选集合：路径 → 选中时记录的条目（供批量删除判断类型），anchor 是 Shift 连选的起点。
 * 视图变化（折叠/隐藏/搜索）不改写它；数据源换代才整体清空。
 */
export type FileSelection = {
  readonly entries: ReadonlyMap<string, TreeEntry>
  readonly anchor?: string
}

export const EMPTY_SELECTION: FileSelection = { entries: new Map() }

/** TreeView 把修饰键归成这三种手势，选择逻辑不关心原始事件。 */
export type SelectGesture = 'single' | 'toggle' | 'range'

export function selectionFromEntries(entries: Iterable<TreeEntry>, anchor?: string): FileSelection {
  const map = new Map<string, TreeEntry>()
  for (const entry of entries) map.set(entry.path, entry)
  return {
    entries: map,
    anchor: anchor !== undefined && map.has(anchor) ? anchor : undefined,
  }
}

/**
 * 普通单击回到单选；Ctrl 切换并更新锚点；Shift 用锚点到目标的可见行范围替换选择。
 * 锚点当前不可见（折叠/隐藏/换视图）时 Shift 退化为普通单击并重设锚点。
 */
export function applySelectGesture(
  selection: FileSelection,
  entry: TreeEntry,
  gesture: SelectGesture,
  visible: readonly TreeEntry[],
): FileSelection {
  if (gesture === 'single') return selectionFromEntries([entry], entry.path)
  if (gesture === 'toggle') {
    const entries = new Map(selection.entries)
    if (entries.has(entry.path)) entries.delete(entry.path)
    else entries.set(entry.path, entry)
    return { entries, anchor: entry.path }
  }
  const anchor = selection.anchor
  const anchorIndex = anchor === undefined ? -1 : visible.findIndex((item) => item.path === anchor)
  const targetIndex = visible.findIndex((item) => item.path === entry.path)
  if (anchorIndex < 0 || targetIndex < 0) return selectionFromEntries([entry], entry.path)
  const from = Math.min(anchorIndex, targetIndex)
  const to = Math.max(anchorIndex, targetIndex)
  const entries = new Map<string, TreeEntry>()
  for (const item of visible.slice(from, to + 1)) entries.set(item.path, item)
  return { entries, anchor }
}

/** 从选择中移除命中路径；锚点随之消失时一并清掉。未命中任何条目时原样返回。 */
export function withoutSelected(selection: FileSelection, remove: (path: string) => boolean): FileSelection {
  let changed = false
  const entries = new Map<string, TreeEntry>()
  for (const [path, entry] of selection.entries) {
    if (remove(path)) changed = true
    else entries.set(path, entry)
  }
  if (!changed) return selection
  return {
    entries,
    anchor: selection.anchor !== undefined && entries.has(selection.anchor) ? selection.anchor : undefined,
  }
}

/** 刷新校准：只有父目录这次重读成功、且条目确实不在时，才把它从选择中移除。 */
export function pruneMissingSelected(
  selection: FileSelection,
  read: ReadonlySet<string>,
  present: ReadonlySet<string>,
  root: string,
): FileSelection {
  return withoutSelected(selection, (path) => read.has(parentOf(path, root)) && !present.has(path))
}

/** 重命名唯一已选条目后：选择里的路径与锚点跟到新路径。 */
export function renameSelected(selection: FileSelection, from: string, to: string, renamed: TreeEntry): FileSelection {
  if (!selection.entries.has(from)) return selection
  const entries = new Map(selection.entries)
  entries.delete(from)
  entries.set(to, { ...renamed, path: to })
  return {
    entries,
    anchor: selection.anchor === from ? to : selection.anchor,
  }
}

/**
 * 删除目标归一：按已加载树的先序（含折叠与隐藏条目）输出，去掉被其他已选目录覆盖的后代，
 * 其余已选条目（文件、链接、特殊项）各自是独立目标。不在树序里的已选项仍然输出，不静默丢弃。
 */
export function normalizeDeleteTargets(
  selected: Iterable<TreeEntry>,
  ordered: readonly TreeEntry[],
  root?: string,
): TreeEntry[] {
  const byPath = new Map<string, TreeEntry>()
  for (const entry of selected) byPath.set(entry.path, entry)
  if (byPath.size === 0) return []

  const orderedSelected: TreeEntry[] = []
  const placed = new Set<string>()
  for (const entry of ordered) {
    if (!byPath.has(entry.path)) continue
    orderedSelected.push(entry)
    placed.add(entry.path)
  }
  for (const [path, entry] of byPath) {
    if (placed.has(path)) continue
    orderedSelected.push(entry)
  }
  const selectedDirs = orderedSelected.filter((entry) => entry.type === 'dir')
  return orderedSelected.filter(
    (entry) => !selectedDirs.some((dir) => dir.path !== entry.path && isAtOrUnder(entry.path, dir.path, root)),
  )
}
