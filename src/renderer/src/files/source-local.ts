import type { LocalEntryDto } from '../../../shared/ipc'
import { api } from '../api'
import { relativeTo } from './path'
import type { FileSource, TreeEntry } from './source'

/**
 * 搜索上限：深度按「搜索起点下的条目层数」计。面板块是浏览工具而不是全盘索引 ——
 * 每多一层就是一批 IPC 往返，超过 8 层与 500 条对项目导航已无价值。
 */
export const SEARCH_MAX_DEPTH = 8
export const SEARCH_MAX_RESULTS = 500

/** 本地目录项 → TreeEntry：与远端映射同形，`other` 原样保留（符号链接等不猜类型）。 */
export function toLocalTreeEntry(entry: LocalEntryDto): TreeEntry {
  const treeEntry: TreeEntry = {
    name: entry.name,
    path: entry.path,
    type: entry.type,
    isHidden: entry.isHidden,
  }
  if (treeEntry.type === 'file') treeEntry.size = entry.size
  return treeEntry
}

/**
 * 本地面板的根：优先用本地会话的启动目录（它就是 OSC 7 缺位时上下文栏的降级来源），
 * 拿不到（标签还没连上）再问主进程要家目录，避免首帧面板没有根。
 */
export async function resolveLocalRoot(initialCwd: string | undefined): Promise<string> {
  return initialCwd || (await api.localFs.homeDir())
}

/** 大小写不敏感的包含匹配；空查询不命中，否则一次空搜索会走满整棵树。 */
export function matchesQuery(name: string, query: string): boolean {
  const needle = query.trim().toLowerCase()
  return needle !== '' && name.toLowerCase().includes(needle)
}

/**
 * 在 `prefix` 下递归查找命中项。
 *
 * 取消与超时都表现为 `signal` 触发：此时返回已得条目而不是抛错，UI 才能保留结果并标注「未搜完」。
 * 单个目录不可读（无权限、刚被删除）只跳过该分支，不拖垮整次搜索。
 * 结果 `name` 用相对搜索起点的路径 —— 结果是平铺列表，同名文件只能靠它区分。
 */
async function searchLocal(prefix: string, query: string, signal: AbortSignal): Promise<TreeEntry[]> {
  const results: TreeEntry[] = []
  if (signal.aborted || query.trim() === '') return results

  const walk = async (directory: string, directoryDepth: number): Promise<void> => {
    if (signal.aborted || results.length >= SEARCH_MAX_RESULTS) return
    let entries: TreeEntry[]
    try {
      entries = (await api.localFs.listDir(directory)).map(toLocalTreeEntry)
    } catch {
      return
    }
    // await 之后必须重新检查：读取期间用户可能已经取消（或已集满上限）。
    if (signal.aborted) return
    for (const entry of entries) {
      if (signal.aborted || results.length >= SEARCH_MAX_RESULTS) return
      if (matchesQuery(entry.name, query)) {
        results.push({ ...entry, name: relativeTo(entry.path, prefix) || entry.name })
      }
      // 不进入 other：符号链接/联接点可能指回祖先目录，递归会成环。
      if (entry.type === 'dir' && directoryDepth + 1 < SEARCH_MAX_DEPTH) {
        await walk(entry.path, directoryDepth + 1)
      }
    }
  }

  await walk(prefix, 0)
  return results
}

/** 本地数据源：把 `localfs:*` 通道换成 FileSource 的形状，面板代码与远端共用一份。 */
export function createLocalSource(input: { root: string }): FileSource {
  const root = input.root
  return {
    kind: 'local',
    root,
    list: async (path) => (await api.localFs.listDir(path)).map(toLocalTreeEntry),
    readDocument: (path) => api.localFs.readDocument(path),
    saveText: async (path, text, format) => {
      await api.localFs.saveText(path, text, format)
    },
    mkdir: async (path) => {
      await api.localFs.mkdir(path)
    },
    writeFile: async (path) => {
      await api.localFs.writeFile(path)
    },
    rename: async (from, to) => {
      await api.localFs.rename(from, to)
    },
    remove: async (path, kind) => {
      await api.localFs.remove(path, kind)
    },
    // 本机文件没有「传输」语义：上传/下载入口只在 supportsTransfer 时出现。
    supportsTransfer: false,
    search: (prefix, query, signal) => searchLocal(prefix, query, signal),
  }
}
