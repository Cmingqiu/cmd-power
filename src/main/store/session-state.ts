import { join } from 'node:path'
import type { AuthKind, HostSummary, SessionSnapshot, SessionTabSnapshot } from '../../shared/ipc'
import { JsonStore } from './json-store'

const SCHEMA_VERSION = 1

type SessionStateFile = {
  schemaVersion: number
  snapshot: SessionSnapshot | null
}

type RawRecord = Record<string, unknown>

function isRecord(value: unknown): value is RawRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const AUTH_KINDS: readonly AuthKind[] = ['password', 'privateKey', 'keyboardInteractive']
const SOURCES: readonly HostSummary['source'][] = ['manual', 'ssh-config']

function normalizeHost(value: unknown): HostSummary | undefined {
  if (!isRecord(value)) return undefined
  const { id, name, host, port, username, authKind, hasStoredSecret, source } = value
  if (typeof id !== 'string' || id.length === 0) return undefined
  if (typeof name !== 'string' || typeof host !== 'string' || typeof username !== 'string') return undefined
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65_535) return undefined
  if (typeof authKind !== 'string' || !(AUTH_KINDS as readonly string[]).includes(authKind)) return undefined
  if (typeof hasStoredSecret !== 'boolean') return undefined
  if (typeof source !== 'string' || !(SOURCES as readonly string[]).includes(source)) return undefined
  return {
    id,
    name,
    host,
    port,
    username,
    authKind: authKind as AuthKind,
    hasStoredSecret,
    source: source as HostSummary['source'],
  }
}

/**
 * 快照可能被手改或来自旧版本：整体结构不对当作没有快照；单条标签坏了只丢那一条，
 * 不让一份坏数据把应用拦在启动前。
 */
export function normalizeSessionSnapshot(raw: unknown): SessionSnapshot | null {
  if (!isRecord(raw) || !Array.isArray(raw.tabs)) return null
  const tabs: SessionTabSnapshot[] = []
  const seen = new Set<string>()
  for (const item of raw.tabs) {
    if (!isRecord(item)) continue
    const { id, kind, title, group } = item
    if (typeof id !== 'string' || id.length === 0 || seen.has(id)) continue
    if (typeof title !== 'string' || title.trim().length === 0) continue
    if (typeof group !== 'string') continue
    if (kind === 'local') {
      tabs.push({ id, kind, title, group })
    } else if (kind === 'ssh') {
      const host = normalizeHost(item.host)
      if (!host) continue
      tabs.push({ id, kind, host, title, group })
    } else {
      continue
    }
    seen.add(id)
  }
  const activeId = typeof raw.activeId === 'string' && seen.has(raw.activeId) ? raw.activeId : null
  return { tabs, activeId }
}

function normalizeFile(raw: unknown): SessionStateFile {
  // 只认当前版本：缺版本号或未来版本不硬套这套结构，当作没有快照。
  const snapshot =
    isRecord(raw) && raw.schemaVersion === SCHEMA_VERSION ? normalizeSessionSnapshot(raw.snapshot) : null
  return { schemaVersion: SCHEMA_VERSION, snapshot }
}

/** 会话快照存储：每次变更写一版；并发保存按到达顺序串行，最后一次调用一定是最终值。 */
export class SessionStateStore {
  private readonly store: JsonStore<SessionStateFile>
  private pending: Promise<void> = Promise.resolve()

  constructor(directory: string) {
    this.store = new JsonStore(
      join(directory, 'sessions.json'),
      () => ({ schemaVersion: SCHEMA_VERSION, snapshot: null }),
      normalizeFile,
    )
  }

  async read(): Promise<SessionSnapshot | null> {
    return (await this.store.read()).snapshot
  }

  save(snapshot: SessionSnapshot): Promise<void> {
    const run = this.pending.then(() => this.store.write({ schemaVersion: SCHEMA_VERSION, snapshot }))
    // 某一笔失败不打断后面的写入；调用方收到的仍是这一笔自己的结果。
    this.pending = run.catch(() => {})
    return run
  }

  /** 等当前已排队的写入全部落定（退出前用）；等待期间新追加的写入也一起等。 */
  async flush(): Promise<void> {
    for (;;) {
      const pending = this.pending
      await pending
      if (pending === this.pending) return
    }
  }
}
