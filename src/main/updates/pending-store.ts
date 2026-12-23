import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type PendingUpdate = { version: string; downloadedFile: string }

export interface PendingUpdateStoreLike {
  read(): PendingUpdate | null
  write(update: PendingUpdate): void
  clear(): void
}

function isPendingUpdate(value: unknown): value is PendingUpdate {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return (
    typeof record['version'] === 'string' &&
    record['version'].length > 0 &&
    typeof record['downloadedFile'] === 'string' &&
    record['downloadedFile'].length > 0
  )
}

/** 跨启动待安装记录：userData 下独立小 JSON，读写失败不影响更新状态机。 */
export class PendingUpdateStore implements PendingUpdateStoreLike {
  readonly filePath: string
  private readonly directory: string

  constructor(directory: string) {
    this.directory = directory
    this.filePath = join(directory, 'pending-update.json')
  }

  read(): PendingUpdate | null {
    let text: string
    try {
      text = readFileSync(this.filePath, 'utf8')
    } catch {
      return null
    }
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      this.discardInvalid()
      return null
    }
    if (!isPendingUpdate(raw)) {
      this.discardInvalid()
      return null
    }
    return { version: raw.version, downloadedFile: raw.downloadedFile }
  }

  /** 损坏、空文件或字段不完整的记录没有恢复价值，读到时直接清掉。 */
  private discardInvalid(): void {
    this.clear()
  }

  write(update: PendingUpdate): void {
    if (!isPendingUpdate(update)) return
    const temporary = `${this.filePath}.tmp`
    try {
      mkdirSync(this.directory, { recursive: true })
      writeFileSync(temporary, JSON.stringify({ version: update.version, downloadedFile: update.downloadedFile }), 'utf8')
      renameSync(temporary, this.filePath)
    } catch {
      try {
        rmSync(temporary, { force: true })
      } catch {
        // 清理临时文件失败也不影响更新流程。
      }
    }
  }

  clear(): void {
    try {
      rmSync(this.filePath, { force: true })
    } catch {
      // 删除失败留给下次写入覆盖或下次启动校验。
    }
  }
}
