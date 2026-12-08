import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  addHistoryEntry,
  clearHistory,
  clearHistoryForHost,
  type HistoryEntry,
} from '../../renderer/src/hints/history-rules'

/**
 * 命令历史（全局一份，每条带来源主机标记）。
 * 选 JSONL 而非 JSON 数组是为了追加与坏行隔离：一条解析失败不影响其余历史。
 * 上限按行数计，超限时保留最近使用的一半并重写文件——避免文件无限增长。
 */
const MAX_LINES = 5000
const KEPT_LINES = 2500

export type HistoryRecordInput = { command: string; hostId: string }

function parseLine(line: string): HistoryEntry | undefined {
  try {
    const value = JSON.parse(line) as Partial<HistoryEntry>
    if (typeof value.command !== 'string' || value.command.length === 0) return undefined
    if (typeof value.hostId !== 'string' || value.hostId.length === 0) return undefined
    if (typeof value.lastUsed !== 'number' || !Number.isFinite(value.lastUsed)) return undefined
    if (typeof value.useCount !== 'number' || !Number.isFinite(value.useCount)) return undefined
    return { command: value.command, hostId: value.hostId, lastUsed: value.lastUsed, useCount: value.useCount }
  } catch {
    // 坏行直接丢弃：历史是提示的辅助数据，不值得为一行坏数据拒绝整份历史。
    return undefined
  }
}

function byRecent(a: HistoryEntry, b: HistoryEntry): number {
  return b.lastUsed - a.lastUsed
}

export class HistoryStore {
  private readonly filePath: string
  private entries: HistoryEntry[] | undefined

  constructor(directory: string) {
    this.filePath = join(directory, 'history.jsonl')
  }

  async list(): Promise<HistoryEntry[]> {
    return [...(await this.load())]
  }

  /** 写入并返回完整列表，渲染层拿到后可直接刷新候选。 */
  async record(input: HistoryRecordInput): Promise<HistoryEntry[]> {
    const next = addHistoryEntry(await this.load(), { ...input, now: Date.now() })
    return [...(await this.persist(next))]
  }

  async clear(): Promise<void> {
    await this.persist(clearHistory())
  }

  async clearForHost(hostId: string): Promise<void> {
    await this.persist(clearHistoryForHost(await this.load(), hostId))
  }

  private async load(): Promise<HistoryEntry[]> {
    if (this.entries !== undefined) return this.entries

    try {
      const text = await readFile(this.filePath, 'utf8')
      const parsed = text.split('\n').map(parseLine).filter((entry): entry is HistoryEntry => entry !== undefined)
      // 上次异常退出可能留下超过上限的文件，读到时就地轮转。
      this.entries = parsed.length > MAX_LINES ? await this.persist(parsed) : parsed
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      this.entries = []
    }
    return this.entries
  }

  /** 超限按最近使用轮转；写临时文件再 rename，避免中途退出留下半截历史。 */
  private async persist(entries: HistoryEntry[]): Promise<HistoryEntry[]> {
    const kept = entries.length > MAX_LINES ? [...entries].sort(byRecent).slice(0, KEPT_LINES) : entries
    this.entries = kept
    await mkdir(dirname(this.filePath), { recursive: true })
    const lines = kept.map((entry) => JSON.stringify(entry))
    await writeFile(`${this.filePath}.tmp`, lines.length > 0 ? `${lines.join('\n')}\n` : '', 'utf8')
    await rename(`${this.filePath}.tmp`, this.filePath)
    return kept
  }
}
