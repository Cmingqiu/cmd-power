/**
 * 历史记录规则（纯规则，不碰文件、不做轮转）：默认不记是隐私底线——
 * 只有每个字符都被远端回显过、且以回车结束的行才允许入库，不依赖任何提示符黑名单。
 */
import type { CandidateSeed } from './candidates'

export type HistoryEntry = {
  /** 命令行原文。 */
  command: string
  /** 来源主机 id：命令历史全局共享，但每条都带来源标记。 */
  hostId: string
  /** 最近使用时间（毫秒时间戳）。 */
  lastUsed: number
  /** 使用频次。 */
  useCount: number
}

export type RecordInput = {
  line: string
  /** 该行每个字符都被远端回显过（来自回显对齐模型）。 */
  fullyEchoed: boolean
  hostId: string
  paused: boolean
}

export type RecordDecision =
  | { record: true; command: string; hostId: string }
  | { record: false; reason: 'paused' | 'not-echoed' | 'blank' | 'leading-space' }

export function decideRecord(input: RecordInput): RecordDecision {
  if (input.paused) return { record: false, reason: 'paused' }
  // 回显没对齐说明这行可能根本不该出现在屏幕上（密码、验证码、sudo -S…）。
  if (!input.fullyEchoed) return { record: false, reason: 'not-echoed' }
  if (input.line.trim().length === 0) return { record: false, reason: 'blank' }
  // 空格开头是「不要记录这条」的通用约定。
  if (input.line.startsWith(' ')) return { record: false, reason: 'leading-space' }
  return { record: true, command: input.line, hostId: input.hostId }
}

/** 同一主机上的同一命令只保留一条：累加频次并刷新最近使用时间。 */
export function addHistoryEntry(
  entries: readonly HistoryEntry[],
  input: { command: string; hostId: string; now: number },
): HistoryEntry[] {
  const existing = entries.find((entry) => entry.command === input.command && entry.hostId === input.hostId)
  if (!existing) {
    return [...entries, { command: input.command, hostId: input.hostId, lastUsed: input.now, useCount: 1 }]
  }
  return entries.map((entry) =>
    entry === existing ? { ...entry, lastUsed: input.now, useCount: entry.useCount + 1 } : entry,
  )
}

export function clearHistory(): HistoryEntry[] {
  return []
}

/** 按主机清除只删该主机的条目：命令历史是全局的，但来源标记让它能精确撤回。 */
export function clearHistoryForHost(entries: readonly HistoryEntry[], hostId: string): HistoryEntry[] {
  return entries.filter((entry) => entry.hostId !== hostId)
}

export function historySeeds(entries: readonly HistoryEntry[]): CandidateSeed[] {
  return entries.map((entry) => ({
    text: entry.command,
    source: 'history',
    lastUsed: entry.lastUsed,
    useCount: entry.useCount,
  }))
}
