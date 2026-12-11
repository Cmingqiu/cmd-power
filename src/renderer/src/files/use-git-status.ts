import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { GitStatusDto, GitStatusInput } from '../../../shared/ipc'
import { api } from '../api'
import type { GitMark } from './source'

/** 与 design D5 一致：cwd 变化与刷新都先等 500ms，连续切目录只发一次查询。 */
export const GIT_STATUS_DEBOUNCE_MS = 500

export type GitStatusState = {
  branch: string | null
  changes: Record<string, GitMark> | null
}

const EMPTY_STATUS: GitStatusState = { branch: null, changes: null }

/**
 * 快照带目标键：渲染期按当前键过滤，select 生效前晚到的旧结果也不会闪到界面上。
 * `key` 为空串表示「当前没有可展示结果」（未启用 / 无路径 / 结果已作废）。
 */
type Snapshot = GitStatusState & { key: string }

const EMPTY_SNAPSHOT: Snapshot = { key: '', ...EMPTY_STATUS }

export type GitStatusTarget = { key: string; input: GitStatusInput }

export type GitStatusQuery = {
  getSnapshot(): Snapshot
  subscribe(listener: () => void): () => void
  /** 设置当前查询目标；换目标立即作废在途请求，同一目标只重排防抖。 */
  select(target: GitStatusTarget | undefined): void
  /** 跳过防抖立即重查当前目标（刷新按钮）。 */
  refresh(): void
}

/**
 * 查询协调器：防抖 + 请求代数。与 React 解耦，单测用假定时器直接锁竞态行为。
 * 丢弃规则是「只认最后一次排期」：换会话或同目标重查都会让旧请求的代数过期。
 */
export function createGitStatusQuery(options: {
  fetch: (input: GitStatusInput) => Promise<GitStatusDto>
  debounceMs?: number
}): GitStatusQuery {
  const debounceMs = options.debounceMs ?? GIT_STATUS_DEBOUNCE_MS
  let snapshot: Snapshot = EMPTY_SNAPSHOT
  let target: GitStatusTarget | undefined
  /** 请求代数：每次排期/清空都自增，回写前比对，晚到的旧结果直接丢弃。 */
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const listeners = new Set<() => void>()

  function publish(next: Snapshot): void {
    snapshot = next
    for (const listener of listeners) listener()
  }

  function clearTimer(): void {
    if (timer === undefined) return
    clearTimeout(timer)
    timer = undefined
  }

  function schedule(next: GitStatusTarget, delay: number): void {
    clearTimer()
    const requestGeneration = ++generation
    timer = setTimeout(() => {
      timer = undefined
      void options.fetch(next.input).then(
        (result) => {
          if (requestGeneration !== generation) return
          publish({ key: next.key, branch: result.branch, changes: result.changes })
        },
        () => {
          // 失败静默：主进程已把非仓库/超时/失败降级成空结果，这里只兜 IPC 层异常。
          if (requestGeneration !== generation) return
          publish(EMPTY_SNAPSHOT)
        },
      )
    }, delay)
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    select(next) {
      const sameTarget = next !== undefined && target?.key === next.key
      target = next
      if (!next) {
        generation += 1
        clearTimer()
        if (snapshot !== EMPTY_SNAPSHOT) publish(EMPTY_SNAPSHOT)
        return
      }
      if (!sameTarget) {
        // 换代：上一目标的在途请求立即失效，旧结果不会再写回。
        generation += 1
        clearTimer()
        if (snapshot.key !== next.key) publish(EMPTY_SNAPSHOT)
      }
      schedule(next, debounceMs)
    },
    refresh() {
      if (!target) return
      schedule(target, 0)
    },
  }
}

export type UseGitStatusInput = {
  source: 'local' | 'remote'
  /** 要查的绝对路径（会话当前目录 / 面板根）；空值表示还不知道路径。 */
  root: string | undefined
  /** 远端查询必须带会话 id；本地查询忽略。 */
  sessionId?: string
  enabled: boolean
}

export type UseGitStatusResult = GitStatusState & {
  /** 跳过防抖立即重查，给「刷新」按钮用。 */
  refresh: () => void
}

/**
 * 查询键：来源 + 会话 + 路径。任一变化即换代；空串表示当前没有可查目标。
 * 远端缺会话 id 时不发请求：SSH exec 没有会话就无从查起。
 */
export function gitStatusKeyOf(input: UseGitStatusInput): string {
  if (!input.enabled) return ''
  const root = input.root?.trim()
  if (!root) return ''
  if (input.source === 'remote' && !input.sessionId) return ''
  // 只有远端查询与会话绑定：本地标签重连换了 sessionId，路径没变就不该重查。
  const session = input.source === 'remote' ? (input.sessionId ?? '') : ''
  return `${input.source}\u0000${session}\u0000${root}`
}

/**
 * 当前会话的 git 状态：调用一次，`branch` 给上下文栏、`changes` 给文件面板。
 * 换会话时旧结果由查询键过滤 + 请求代数双重拦截，绝不会盖住当前会话（Review Focus 1）。
 */
export function useGitStatus(input: UseGitStatusInput): UseGitStatusResult {
  const key = gitStatusKeyOf(input)
  const [query] = useState(() => createGitStatusQuery({ fetch: (target) => api.git.status(target) }))
  const snapshot = useSyncExternalStore(query.subscribe, query.getSnapshot, query.getSnapshot)
  // 同步过滤：select 在 effect 里晚一拍执行，这期间也不能把上一会话的结果显示出来。
  const visible = snapshot.key === key ? snapshot : EMPTY_SNAPSHOT
  const { source, sessionId, enabled } = input
  /** 与查询键同口径：路径两侧空白不算目标，避免把空白串发给主进程。 */
  const path = input.root?.trim() ?? ''

  useEffect(() => {
    if (!key) {
      query.select(undefined)
      return
    }
    query.select({ key, input: { source, path, sessionId } })
    // 目标变化或卸载时作废在途请求并停掉定时器；新目标由下一轮 effect 接手。
    return () => query.select(undefined)
  }, [enabled, key, path, query, sessionId, source])

  const refresh = useCallback(() => query.refresh(), [query])

  return { branch: visible.branch, changes: visible.changes, refresh }
}
