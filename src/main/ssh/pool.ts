import { ConnectError, connectHost, type ConnectRequest, type SshConnection } from './connect'

export type PooledConnection = {
  readonly connection: SshConnection
  /** 连接意外断开时触发（每持有者一次）。 */
  onLost: (handler: () => void) => () => void
  /** 释放一次占用；降为 0 后启动空闲计时，超时断开连接。 */
  release: () => void
}

type Entry = {
  key: string
  connection: SshConnection
  refs: number
  idleTimer?: NodeJS.Timeout
  lost: boolean
  lostHandlers: Set<() => void>
}

export type SshPoolOptions = {
  /** 最后一个通道关闭后，连接保留多久再断开。 */
  idleDisconnectMs?: number
  connect?: typeof connectHost
}

/**
 * 每台主机至多一条连接，多个标签共享；最后一个占用释放后延迟断开。
 * 连接层故障会广播给所有持有者，而不是让某个标签静默失效。
 */
export class SshPool {
  private readonly entries = new Map<string, Entry>()
  private readonly idleDisconnectMs: number
  private readonly connectFn: typeof connectHost

  constructor(options: SshPoolOptions = {}) {
    this.idleDisconnectMs = options.idleDisconnectMs ?? 60_000
    this.connectFn = options.connect ?? connectHost
  }

  static keyOf(request: Pick<ConnectRequest, 'host' | 'port' | 'username'>): string {
    return `${request.username}@${request.host}:${request.port ?? 22}`
  }

  async acquire(request: ConnectRequest): Promise<PooledConnection> {
    const key = SshPool.keyOf(request)
    const existing = this.entries.get(key)
    if (process.env['CMDPOWER_DEBUG']) {
      console.log('[pool] acquire', key, existing ? 'reuse' : 'new')
    }
    if (existing && !existing.lost) {
      if (existing.idleTimer) {
        clearTimeout(existing.idleTimer)
        existing.idleTimer = undefined
      }
      existing.refs += 1
      return this.wrap(existing)
    }

    const connection = await this.connectFn(request)
    const entry: Entry = {
      key,
      connection,
      refs: 1,
      lost: false,
      lostHandlers: new Set(),
    }
    this.entries.set(key, entry)

    connection.client.on('close', () => {
      this.markLost(entry)
    })
    connection.client.on('error', () => {
      this.markLost(entry)
    })

    return this.wrap(entry)
  }

  /** 仅用于测试与诊断：当前缓存的连接数。 */
  get size(): number {
    return this.entries.size
  }

  has(key: string): boolean {
    return this.entries.has(key)
  }

  private wrap(entry: Entry): PooledConnection {
    let released = false
    return {
      connection: entry.connection,
      onLost: (handler) => {
        if (entry.lost) {
          handler()
          return () => {}
        }
        entry.lostHandlers.add(handler)
        return () => entry.lostHandlers.delete(handler)
      },
      release: () => {
        if (released) return
        released = true
        entry.refs = Math.max(0, entry.refs - 1)
        if (entry.refs > 0 || entry.lost) return
        if (entry.idleTimer) return
        entry.idleTimer = setTimeout(() => {
          if (entry.refs > 0) return
          this.closeEntry(entry, 'idle')
        }, this.idleDisconnectMs)
        entry.idleTimer.unref?.()
      },
    }
  }

  private closeEntry(entry: Entry, _reason: 'idle' | 'lost'): void {
    if (process.env['CMDPOWER_DEBUG']) {
      console.log('[pool] closeEntry', entry.key, 'refs=', entry.refs, 'reason=', _reason)
    }
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer)
      entry.idleTimer = undefined
    }
    this.entries.delete(entry.key)
    try {
      entry.connection.end()
    } catch {
      // 连接已经断了，忽略。
    }
  }

  private markLost(entry: Entry): void {
    if (entry.lost) return
    if (process.env['CMDPOWER_DEBUG']) {
      console.log('[pool] connection lost', entry.key)
    }
    entry.lost = true
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer)
      entry.idleTimer = undefined
    }
    this.entries.delete(entry.key)
    const handlers = [...entry.lostHandlers]
    entry.lostHandlers.clear()
    for (const handler of handlers) handler()
  }

  /** 关闭池中全部连接（应用退出时调用）。 */
  dispose(): void {
    for (const entry of [...this.entries.values()]) this.closeEntry(entry, 'idle')
    this.entries.clear()
  }
}

export { ConnectError }
