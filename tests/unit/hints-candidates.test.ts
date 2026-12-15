import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CANDIDATE_LIMIT,
  buildCandidateSet,
  matchRanges,
  nextQuery,
  settleQuery,
  uniqueCandidate,
} from '../../src/renderer/src/hints/candidates'
import type { CandidateQuery, CandidateSeed } from '../../src/renderer/src/hints/candidates'

/** 所有来源统一成「补全后的整行文本」，这里只关心合并与排序，不关心来源细节。 */
function seed(
  text: string,
  source: CandidateSeed['source'] = 'history',
  lastUsed = 0,
  useCount = 1,
): CandidateSeed {
  return { text, source, lastUsed, useCount }
}

describe('buildCandidateSet（来源合并与排序）', () => {
  it('空输入不产生候选', () => {
    expect(buildCandidateSet('', [seed('ls')])).toEqual({ candidates: [], total: 0 })
  })

  it('只保留以输入为前缀的候选，最近使用的排在前面', () => {
    const set = buildCandidateSet('do', [seed('docker ps', 'history', 10), seed('docker compose up', 'history', 20)])
    expect(set.candidates.map((item) => item.text)).toEqual(['docker compose up', 'docker ps'])
    expect(set.total).toBe(2)
  })

  it('最近使用时间相同的时候按使用频次排序', () => {
    const set = buildCandidateSet('git s', [seed('git status', 'history', 5, 1), seed('git stash', 'history', 5, 4)])
    expect(set.candidates.map((item) => item.text)).toEqual(['git stash', 'git status'])
  })

  it('三类来源合并进同一个候选集', () => {
    const set = buildCandidateSet('npm run ', [
      seed('npm run build', 'history', 10),
      seed('npm run dev', 'snippet', 30),
      seed('npm run build:watch', 'path', 20),
    ])
    expect(set.candidates.map((item) => item.text)).toEqual(['npm run dev', 'npm run build:watch', 'npm run build'])
    expect(new Set(set.candidates.map((item) => item.source))).toEqual(new Set(['history', 'snippet', 'path']))
  })

  it('同一补全结果来自多个来源时去重，保留更适合排序的那条', () => {
    const set = buildCandidateSet('git st', [
      seed('git status', 'history', 10, 3),
      seed('git status', 'snippet', 30, 1),
    ])
    expect(set.total).toBe(1)
    expect(set.candidates).toHaveLength(1)
    expect(set.candidates[0]?.source).toBe('snippet')
  })

  it('补全结果等于输入的候选没有剩余文本，直接排除', () => {
    expect(buildCandidateSet('ls', [seed('ls')]).total).toBe(0)
  })

  it('不匹配前缀的来源不会被混进来', () => {
    const set = buildCandidateSet('cd /var/lo', [seed('docker ps')])
    expect(set.total).toBe(0)
  })

  it('数量上限可配置，截断不改变匹配总数', () => {
    const seeds = [seed('aaa1', 'history', 3), seed('aaa2', 'history', 2), seed('aaa3', 'history', 1)]
    const set = buildCandidateSet('aaa', seeds, 2)
    expect(set.candidates.map((item) => item.text)).toEqual(['aaa1', 'aaa2'])
    expect(set.total).toBe(3)

    expect(buildCandidateSet('aaa', seeds).candidates).toHaveLength(Math.min(seeds.length, DEFAULT_CANDIDATE_LIMIT))
  })
})

describe('matchRanges（候选视图的命中区间）', () => {
  /** 区间必须非空、有序且落在候选文本内；返回原区间方便断言位置。 */
  function validRanges(input: string, text: string): [number, number][] {
    const ranges = matchRanges(input, text)
    expect(ranges.length).toBeGreaterThan(0)
    let previousEnd = 0
    for (const [start, end] of ranges) {
      expect(start).toBeGreaterThanOrEqual(previousEnd)
      expect(end).toBeGreaterThan(start)
      expect(end).toBeLessThanOrEqual(text.length)
      previousEnd = end
    }
    return ranges
  }

  it('高亮输入最后一个 token 在候选文本里的位置', () => {
    expect(validRanges('git co', 'git commit')).toEqual([[4, 6]])
    expect(validRanges('git co', 'git config')).toEqual([[4, 6]])
    expect('git commit'.slice(4, 6)).toBe('co')
  })

  it('优先对齐输入 token 的位置，不点亮候选前缀里碰巧同名的字符', () => {
    // 输入 token 是下标 5 的 "o"；echo 里下标 3 的 o 不是命中片段。
    expect(validRanges('echo o', 'echo one')).toEqual([[5, 6]])
  })

  it('重写型候选按输入 token 在重写后的文本里定位', () => {
    expect(validRanges('cd /var/my', 'cd "/var/my app/"')).toEqual([[4, 11]])
  })

  it('输入以空白结尾（没有 token）时高亮补全出来的后缀', () => {
    expect(validRanges('git ', 'git status')).toEqual([[4, 10]])
    expect(validRanges('cand ', 'cand one')).toEqual([[5, 8]])
  })

  it('找不到 token 时整条高亮兜底，区间仍非空且不越界', () => {
    expect(validRanges('zzz', 'alpha')).toEqual([[0, 5]])
  })
})

describe('uniqueCandidate（只有唯一候选才可接受）', () => {
  it('恰好一个候选时返回它', () => {
    const set = buildCandidateSet('dock', [seed('docker ps')])
    expect(uniqueCandidate(set)?.text).toBe('docker ps')
  })

  it('多候选时不可接受', () => {
    const set = buildCandidateSet('do', [seed('docker ps'), seed('docker compose up')])
    expect(uniqueCandidate(set)).toBeNull()
  })

  it('无候选时不可接受', () => {
    expect(uniqueCandidate(buildCandidateSet('x', []))).toBeNull()
  })

  it('截断到 1 条也不能把多候选误判成唯一候选', () => {
    const set = buildCandidateSet('aaa', [seed('aaa1', 'history', 3), seed('aaa2', 'history', 2), seed('aaa3', 'history', 1)], 1)
    expect(set.candidates).toHaveLength(1)
    expect(set.total).toBe(3)
    expect(uniqueCandidate(set)).toBeNull()
  })
})

describe('settleQuery（过期结果丢弃）', () => {
  it('版本号递增，输入随查询快照一起携带', () => {
    const first = nextQuery(null, 'doc')
    const second = nextQuery(first, 'dock')
    expect(first).toEqual({ token: 1, input: 'doc' })
    expect(second).toEqual({ token: 2, input: 'dock' })
  })

  it('旧查询的结果晚到时被丢弃，不覆盖当前输入的提示', () => {
    const current = nextQuery(nextQuery(null, 'doc'), 'dock')
    const stale = { token: current.token - 1, input: 'doc', seeds: [seed('docker ps')] }
    expect(settleQuery(current, stale)).toBeNull()
  })

  it('token 相同但输入快照不一致也丢弃（防御 token 复用）', () => {
    const current: CandidateQuery = { token: 7, input: 'dock' }
    expect(settleQuery(current, { token: 7, input: 'doc', seeds: [seed('docker ps')] })).toBeNull()
  })

  it('当前查询的结果才被采纳，快速连续输入后提示与完整输入一致', () => {
    const first = nextQuery(null, 'doc')
    const second = nextQuery(first, 'dock')
    const third = nextQuery(second, 'docker ')

    // 乱序到达：先到第二、第三个，最后才到第一个。
    expect(settleQuery(third, { ...second, seeds: [seed('docker ps')] })).toBeNull()
    expect(settleQuery(third, { ...third, seeds: [seed('docker compose up')] })?.total).toBe(1)
    expect(settleQuery(third, { ...first, seeds: [seed('doc.txt')] })).toBeNull()

    const settled = settleQuery(third, { ...third, seeds: [seed('docker compose up')] })
    expect(settled?.candidates.map((item) => item.text)).toEqual(['docker compose up'])
  })

  it('当前查询结果为空时静默降级为空候选集', () => {
    const current = nextQuery(null, 'zzz')
    expect(settleQuery(current, { ...current, seeds: [] })).toEqual({ candidates: [], total: 0 })
  })
})
