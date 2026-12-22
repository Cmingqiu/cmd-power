import type { FileDocumentDto, RemoteEntryDto, TextFileFormat } from '../../../shared/ipc'
import { api, transferApi } from '../api'
import { searchTree } from './search'

/** git 变更标记：与 `GitStatusDto.changes` 的取值一致，注入后由树行右端渲染。 */
export type GitMark = 'M' | 'A' | 'D' | 'U' | 'R'

/**
 * 树节点。`path` 是数据源自身的绝对路径（远端 POSIX、本地 Windows 盘符），
 * 树视图只用它做 key / 测试 ID / 传给 FileSource，不解析它的结构。
 */
export type TreeEntry = {
  name: string
  path: string
  type: 'dir' | 'file' | 'other'
  isHidden: boolean
  size?: number
  /** 由 FilesPane 按 `GitStatusDto.changes` 注入；远端与本地共用同一条注入路径。 */
  git?: GitMark
}

type Kind = 'dir' | 'file' | 'other'

/**
 * 文件面板的唯一数据来源：远端 SFTP 与本地文件系统各自实现，
 * TreeView 只认这个接口，不知道根是 `/` 还是 `C:\`。
 *
 * `search` 是 Task 13 的接口位，形态固定为 `search(prefix, query, signal)`：
 * 返回上限 500 条、深度 8，`signal` 触发后保留已得结果并尽快返回。
 */
export type FileSource = {
  kind: 'remote' | 'local'
  /** 树的根：远端缺省 `/`，本地是 Windows 绝对路径（如 `D:\work\app`）。 */
  root: string
  list(path: string): Promise<TreeEntry[]>
  readDocument(path: string): Promise<FileDocumentDto>
  /** 覆盖保存同一路径的文本，格式元数据来自打开或上次保存的文档。 */
  saveText(path: string, text: string, format: TextFileFormat): Promise<void>
  mkdir(path: string): Promise<void>
  /** 新建空文件；重名由数据源报错，不静默覆盖。 */
  writeFile(path: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  remove(path: string, kind: Exclude<Kind, 'other'>): Promise<void>
  /** 远端 true（上传/下载可达），本地 false（本机文件没有传输语义）。 */
  supportsTransfer: boolean
  search?(prefix: string, query: string, signal: AbortSignal): Promise<TreeEntry[]>
}

/** 远端目录项 → TreeEntry：symlink 归到 other，大小只在文件行有意义。 */
export function toTreeEntry(entry: RemoteEntryDto): TreeEntry {
  const treeEntry: TreeEntry = {
    name: entry.name,
    path: entry.path,
    type: entry.type === 'symlink' ? 'other' : entry.type,
    isHidden: entry.isHidden,
  }
  if (treeEntry.type === 'file') treeEntry.size = entry.size
  return treeEntry
}

/** 远端主机的面板参数：只有 SFTP 走这条数据源。 */
export type RemotePaneInput = {
  sessionId?: string
}

/**
 * 远端数据源：把现有 `fs:*` IPC 换成 FileSource 的形状，不改主进程与 shared 类型。
 * 传输（上传/下载）不属于「列目录」语义，仍由 FilesPane 直接走 transferApi。
 */
export function createRemoteSource(input: RemotePaneInput): FileSource {
  const sessionId = input.sessionId ?? ''
  const list = async (path: string): Promise<TreeEntry[]> => (await api.listDir(sessionId, path)).map(toTreeEntry)
  return {
    kind: 'remote',
    root: '/',
    list,
    readDocument: (path) => api.readDocument(sessionId, path),
    saveText: async (path, text, format) => {
      await api.saveText(sessionId, path, text, format)
    },
    mkdir: async (path) => {
      await api.mkdir(sessionId, path)
    },
    // 远端没有「建空文件」的专用通道，复用 uploadBytes 写一份零字节内容。
    writeFile: async (path) => {
      const parent = path.slice(0, path.lastIndexOf('/')) || '/'
      const name = path.slice(path.lastIndexOf('/') + 1)
      await transferApi.uploadBytes({ sessionId, remoteDir: parent, name, data: new ArrayBuffer(0), conflict: 'skip' })
    },
    rename: async (from, to) => {
      await api.rename(sessionId, from, to)
    },
    remove: async (path, kind) => {
      await api.remove(sessionId, path, kind)
    },
    supportsTransfer: true,
    // 递归遍历与取消/上限口径都在 search.ts 里；这里只把 list 接到 SFTP 上。
    search: async (prefix, query, signal) => (await searchTree(list, prefix, query, signal)).entries,
  }
}
