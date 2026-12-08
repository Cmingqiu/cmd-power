import type { PathEntry } from './hints/path-candidates'

/** 浏览过的路径（来自文件面板与 OSC 7 cwd），路径候选只使用来源主机的历史。 */
export type PathVisit = {
  path: string
  isDir: boolean
}

const MAX_PER_HOST = 200

export class PathHistory {
  private readonly byHost = new Map<string, PathEntry[]>()

  record(hostId: string, visits: readonly PathVisit[], now = Date.now()): void {
    const entries = new Map((this.byHost.get(hostId) ?? []).map((entry) => [entry.path, entry]))
    for (const visit of visits) {
      const existing = entries.get(visit.path)
      entries.set(visit.path, {
        path: visit.path,
        isDir: visit.isDir,
        lastUsed: now,
        useCount: (existing?.useCount ?? 0) + 1,
      })
    }
    // 超上限时按最近使用时间保留，避免长期使用后候选被最早的一批路径淹没。
    const kept = [...entries.values()]
      .sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0))
      .slice(0, MAX_PER_HOST)
    this.byHost.set(hostId, kept)
  }

  forHost(hostId: string): readonly PathEntry[] {
    return this.byHost.get(hostId) ?? []
  }

  clearHost(hostId: string): void {
    this.byHost.delete(hostId)
  }

  clear(): void {
    this.byHost.clear()
  }
}
