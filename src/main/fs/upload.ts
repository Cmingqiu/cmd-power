import { lstat, readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { ConflictChoice } from '../../shared/ipc'
import { SftpError, type RemoteEntryType } from '../ssh/sftp'
import { uniqueName } from './unique-name'

export type UploadRemote = {
  listDir(path: string): Promise<readonly { name: string; type: RemoteEntryType }[]>
  mkdir(path: string): Promise<void>
  upload(
    localPath: string,
    remotePath: string,
    onProgress?: (transferred: number, total: number) => void,
    signal?: AbortSignal,
  ): Promise<void>
}

export type UploadHooks = {
  onProgress?: (name: string, transferred: number, total: number) => void
  signal?: AbortSignal
}

export type UploadOutcome = { skipped: string[] }
export type UploadCandidate = { localPath: string } | { name: string }
export type UploadConflict = { name: string; mismatch: boolean }

export type UploadErrorCode = 'E_UPLOAD_LOCAL' | 'E_UPLOAD_TYPE_CONFLICT'

export class UploadError extends Error {
  constructor(
    readonly code: UploadErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'UploadError'
  }
}

type LocalKind = 'file' | 'dir' | 'other'

function remoteChild(dir: string, name: string): string {
  return dir === '/' ? `/${name}` : `${dir.replace(/\/+$/, '')}/${name}`
}

function relativeChild(dir: string, name: string): string {
  return dir === '' ? name : `${dir}/${name}`
}

function checkAbort(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new SftpError('E_SFTP_CANCELLED', '传输已取消')
}

function sameKind(local: 'file' | 'dir', remote: RemoteEntryType): boolean {
  return (local === 'file' && remote === 'file') || (local === 'dir' && remote === 'dir')
}

function statsKind(info: Awaited<ReturnType<typeof lstat>>): LocalKind {
  return info.isDirectory() ? 'dir' : info.isFile() ? 'file' : 'other'
}

function entryMap(entries: readonly { name: string; type: RemoteEntryType }[]): Map<string, RemoteEntryType> {
  return new Map(entries.map((entry) => [entry.name, entry.type]))
}

function annotateError(error: unknown, path: string): Error {
  if (error instanceof SftpError) {
    if (error.code === 'E_SFTP_CANCELLED') return error
    return new SftpError(error.code, `${path}：${error.message}`)
  }
  if (error instanceof UploadError) return error
  return new UploadError('E_UPLOAD_LOCAL', `${path}：${error instanceof Error ? error.message : String(error)}`)
}

async function withPath<T>(path: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action()
  } catch (error) {
    throw annotateError(error, path)
  }
}

/**
 * 本地文件/目录 → 远端目标目录的递归上传。
 * 进度与跳过路径都用相对目标目录的路径，调用方不必再拼一次。
 */
export async function uploadLocalPaths(
  remote: UploadRemote,
  remoteDir: string,
  localPaths: readonly string[],
  conflict: ConflictChoice,
  hooks: UploadHooks = {},
): Promise<UploadOutcome> {
  const skipped: string[] = []
  const progress = (name: string, transferred: number, total: number): void => {
    hooks.onProgress?.(name, transferred, total)
  }

  const walk = async (
    localDir: string,
    targetDir: string,
    relativeDir: string,
    remoteEntries: Map<string, RemoteEntryType>,
  ): Promise<void> => {
    checkAbort(hooks.signal)
    let entries
    try {
      entries = await readdir(localDir, { withFileTypes: true })
    } catch (error) {
      throw annotateError(error, relativeDir)
    }
    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
    for (const entry of entries) {
      checkAbort(hooks.signal)
      const localPath = join(localDir, entry.name)
      const remotePath = remoteChild(targetDir, entry.name)
      const relativePath = relativeChild(relativeDir, entry.name)
      const remoteType = remoteEntries.get(entry.name)
      if (entry.isDirectory()) {
        if (remoteType === undefined) {
          await withPath(relativePath, () => remote.mkdir(remotePath))
          remoteEntries.set(entry.name, 'dir')
          await walk(localPath, remotePath, relativePath, new Map())
        } else if (remoteType === 'dir') {
          const children = entryMap(await withPath(relativePath, () => remote.listDir(remotePath)))
          await walk(localPath, remotePath, relativePath, children)
        } else {
          skipped.push(relativePath)
        }
      } else if (entry.isFile()) {
        if (remoteType === undefined || remoteType === 'file') {
          await withPath(relativePath, () =>
            remote.upload(
              localPath,
              remotePath,
              (transferred, total) => progress(relativePath, transferred, total),
              hooks.signal,
            ),
          )
          remoteEntries.set(entry.name, 'file')
        } else {
          skipped.push(relativePath)
        }
      } else {
        skipped.push(relativePath)
      }
    }
  }

  const existing = entryMap(await remote.listDir(remoteDir))
  for (const localPath of localPaths) {
    checkAbort(hooks.signal)
    const name = basename(localPath)
    let info
    try {
      info = await lstat(localPath)
    } catch (error) {
      throw annotateError(error, name)
    }
    const kind: LocalKind = statsKind(info)
    if (kind === 'other') {
      skipped.push(name)
      continue
    }
    const remoteType = existing.get(name)
    let targetName = name
    let merge = false
    if (remoteType !== undefined) {
      if (conflict === 'skip') continue
      if (conflict === 'rename') {
        targetName = uniqueName(name, new Set(existing.keys()))
      } else {
        if (!sameKind(kind, remoteType)) {
          throw new UploadError('E_UPLOAD_TYPE_CONFLICT', `目标已有类型不同的同名项，无法覆盖：${name}`)
        }
        merge = kind === 'dir' && remoteType === 'dir'
      }
    }
    const remotePath = remoteChild(remoteDir, targetName)
    if (kind === 'dir') {
      if (merge) {
        const children = entryMap(await withPath(targetName, () => remote.listDir(remotePath)))
        await walk(localPath, remotePath, targetName, children)
      } else {
        await withPath(targetName, () => remote.mkdir(remotePath))
        existing.set(targetName, 'dir')
        await walk(localPath, remotePath, targetName, new Map())
      }
    } else {
      await withPath(targetName, () =>
        remote.upload(
          localPath,
          remotePath,
          (transferred, total) => progress(targetName, transferred, total),
          hooks.signal,
        ),
      )
      existing.set(targetName, 'file')
    }
  }

  return { skipped }
}

export async function checkUploadConflicts(
  remote: Pick<UploadRemote, 'listDir'>,
  remoteDir: string,
  candidates: readonly UploadCandidate[],
): Promise<UploadConflict[]> {
  const existing = entryMap(await remote.listDir(remoteDir))
  const conflicts: UploadConflict[] = []
  for (const candidate of candidates) {
    let name: string
    let kind: LocalKind
    if ('localPath' in candidate) {
      name = basename(candidate.localPath)
      let info
      try {
        info = await lstat(candidate.localPath)
      } catch (error) {
        throw annotateError(error, name)
      }
      kind = statsKind(info)
    } else {
      name = candidate.name
      kind = 'file'
    }
    if (kind === 'other') continue
    const remoteType = existing.get(name)
    if (remoteType === undefined) continue
    conflicts.push({ name, mismatch: !sameKind(kind, remoteType) })
  }
  return conflicts
}
