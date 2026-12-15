/**
 * 候选合并：三类来源（本机命令历史、来源主机的路径、用户片段）统一成「补全后的整行文本」后合并。
 * 路径候选按主机隔离是调用方的责任（见 ADR-0008），这里只负责去重、排序、限数与唯一性判定。
 * 唯一性必须看截断前的总数：把上限截到 1 条时，多候选不能被误判成可接受候选。
 */

export type CandidateSource = 'history' | 'path' | 'snippet'

export type CandidateSeed = {
  /** 补全后的整行文本；虚影文本就是它去掉输入前缀后的剩余部分。 */
  text: string
  source: CandidateSource
  /** 最近使用时间（毫秒时间戳，越大越新）。 */
  lastUsed: number
  /** 使用频次，用于最近使用时间相同时的排序。 */
  useCount: number
}

export type HintCandidate = CandidateSeed

export type CandidateSet = {
  /** 排序并按上限截断后的候选。 */
  candidates: HintCandidate[]
  /** 截断前的匹配总数。 */
  total: number
}

export const DEFAULT_CANDIDATE_LIMIT = 20

export type CandidateQuery = {
  token: number
  input: string
}

export type CandidateQueryResult = CandidateQuery & {
  seeds: readonly CandidateSeed[]
}

export function compareCandidates(a: HintCandidate, b: HintCandidate): number {
  const byRecency = b.lastUsed - a.lastUsed
  if (byRecency !== 0) return byRecency
  const byFrequency = b.useCount - a.useCount
  if (byFrequency !== 0) return byFrequency
  // 剩下的只求稳定可预期：短的在前，再按字典序。
  const byLength = a.text.length - b.text.length
  if (byLength !== 0) return byLength
  return a.text < b.text ? -1 : a.text > b.text ? 1 : 0
}

/** 前缀匹配 + 去重 + 排序 + 截断。输入为空时不产生任何提示。 */
export function buildCandidateSet(
  input: string,
  seeds: readonly CandidateSeed[],
  limit: number = DEFAULT_CANDIDATE_LIMIT,
): CandidateSet {
  if (input.length === 0) return { candidates: [], total: 0 }

  const byText = new Map<string, HintCandidate>()
  for (const seed of seeds) {
    // 补全结果不比输入长说明没有剩余文本：接受它只会白白吃掉按键，不算候选。
    if (seed.text.length <= input.length || !seed.text.startsWith(input)) continue
    const existing = byText.get(seed.text)
    // 同一补全结果来自多个来源时只留一条，避免列表里出现重复项。
    if (!existing || compareCandidates(seed, existing) < 0) byText.set(seed.text, seed)
  }

  const sorted = [...byText.values()].sort(compareCandidates)
  const capped = Math.max(1, Math.trunc(limit))
  return { candidates: sorted.slice(0, capped), total: sorted.length }
}

/**
 * 候选视图的命中区间：高亮输入最后一个 token 在候选文本里的那一次出现。
 * 优先从输入 token 的起点开始找，避免把候选前缀里碰巧同名的字符也点亮（`echo o` 只亮 one 里的 o）。
 * 输入以空白结尾（没有 token）或候选被整体重写（如加引号的路径）时，退回到补充后缀或整条候选，
 * 保证任何候选都至少有一段合法区间可供浮层高亮。
 */
export function matchRanges(input: string, text: string): [number, number][] {
  if (text.length === 0) return []
  const token = /\S+$/.exec(input)
  if (token) {
    const from = token.index
    let start = text.indexOf(token[0], from)
    if (start < 0) start = text.indexOf(token[0])
    if (start >= 0) return [[start, start + token[0].length]]
  }
  if (text.startsWith(input) && text.length > input.length) return [[input.length, text.length]]
  return [[0, text.length]]
}

/** 只有唯一候选才允许本地接受并渲染行内虚影文本。 */
export function uniqueCandidate(set: CandidateSet): HintCandidate | null {
  if (set.total !== 1) return null
  return set.candidates[0] ?? null
}

/** 每次输入变化都换新版本号，异步结果回来时用它判断是否已过期。 */
export function nextQuery(previous: CandidateQuery | null, input: string): CandidateQuery {
  return { token: (previous?.token ?? 0) + 1, input }
}

/**
 * 采纳一次异步查询结果；返回 null 表示结果已过期，调用方必须丢弃，不能拿它覆盖当前提示。
 * token 与输入快照都要对上：只靠 token 无法防住版本号被复用的情况。
 */
export function settleQuery(
  current: CandidateQuery,
  result: CandidateQueryResult,
  limit: number = DEFAULT_CANDIDATE_LIMIT,
): CandidateSet | null {
  if (result.token !== current.token || result.input !== current.input) return null
  return buildCandidateSet(current.input, result.seeds, limit)
}
