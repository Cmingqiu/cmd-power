export type RemoveEntryType = 'dir' | 'file' | 'other'

export type RemoveEntry = {
  path: string
  type: RemoveEntryType
}

/** 删除目录所需的四个最小操作；本地文件系统与 SFTP 各自适配。 */
export type RemoveFs = {
  lstat(path: string): Promise<RemoveEntryType>
  list(path: string): Promise<readonly RemoveEntry[]>
  unlink(path: string): Promise<void>
  rmdir(path: string): Promise<void>
}

/** 保留底层稳定错误码，并记录真正失败的那个条目路径。 */
export class RemovePathError extends Error {
  constructor(
    readonly path: string,
    override readonly cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause))
    this.name = 'RemovePathError'
  }
}

async function at<T>(path: string, operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (cause) {
    throw cause instanceof RemovePathError ? cause : new RemovePathError(path, cause)
  }
}

async function visit(fs: RemoveFs, path: string): Promise<void> {
  const type = await at(path, () => fs.lstat(path))
  // lstat 不跟随链接：链接按 other 处理，只删链接条目本身。
  if (type !== 'dir') {
    await at(path, () => fs.unlink(path))
    return
  }
  const entries = await at(path, () => fs.list(path))
  for (const entry of entries) await visit(fs, entry.path)
  await at(path, () => fs.rmdir(path))
}

/** 深度优先删除：先删全部后代，最后删目录本身；任一步失败立即抛出。 */
export async function removeTree(fs: RemoveFs, path: string): Promise<void> {
  await visit(fs, path)
}
