import type { TreeEntry } from './source'

/**
 * 搜索上限（spec：深度与结果条数上限，默认 500 条）。
 * 深度按「最多找到第几层」计：根的直接子项是第 1 层；第 8 层的目录不再展开。
 */
export const SEARCH_MAX_DEPTH = 8
export const SEARCH_MAX_RESULTS = 500

export type SearchLimits = {
  maxDepth: number
  maxResults: number
}

export const SEARCH_LIMITS: SearchLimits = { maxDepth: SEARCH_MAX_DEPTH, maxResults: SEARCH_MAX_RESULTS }

/** 单层读取函数：远端是 `api.listDir`、本地是 `api.localFs.listDir`，骨架只认这个形状。 */
export type SearchList = (path: string) => Promise<TreeEntry[]>

/** 结果不完整的原因；`complete` 以外都要在面板上提示「未搜完」。 */
export type SearchReason = 'complete' | 'cancelled' | 'limit' | 'depth'

export type SearchOutcome = {
  entries: TreeEntry[]
  reason: SearchReason
}

/**
 * 递归搜索骨架（远端与本地共用）：广度优先逐层读取，命中文件名包含即收下。
 *
 * 为什么这样切：单层读取与取消/上限的口径留在纯函数里，适配器只提供 `list`，
 * 单测因此不碰 IPC；远端取消后 `list` 的返回值保留，深度/条数截断也不会抛错。
 */
export async function searchTree(
  list: SearchList,
  root: string,
  query: string,
  signal: AbortSignal,
  limits: SearchLimits = SEARCH_LIMITS,
): Promise<SearchOutcome> {
  const needle = query.trim().toLowerCase()
  if (!needle) return { entries: [], reason: 'complete' }

  const entries: TreeEntry[] = []
  let depthTruncated = false
  // BFS（队列 + 下标推进，避免 shift 的 O(n²)）：取消时已得结果更贴近面板根。
  const queue: { path: string; depth: number }[] = [{ path: root, depth: 0 }]
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    if (signal.aborted) return { entries, reason: 'cancelled' }
    const current = queue[cursor]!
    let children: TreeEntry[]
    try {
      children = await list(current.path)
    } catch {
      // 单层失败（无权限、刚好被删）只跳过这一层，不终止整次搜索。
      continue
    }
    if (signal.aborted) return { entries, reason: 'cancelled' }

    for (const child of children) {
      if (child.name.toLowerCase().includes(needle)) {
        entries.push(child)
        if (entries.length >= limits.maxResults) return { entries, reason: 'limit' }
      }
      if (child.type !== 'dir') continue
      // 能列出的最深目录是第 maxDepth-1 层，它的子项正好落在第 maxDepth 层。
      if (current.depth + 1 < limits.maxDepth) queue.push({ path: child.path, depth: current.depth + 1 })
      else depthTruncated = true
    }
  }
  return { entries, reason: depthTruncated ? 'depth' : 'complete' }
}
