import { randomUUID } from 'node:crypto'
import type { TerminalPortCommand, TerminalPortMessage } from '../../shared/ipc'
import type { ConnectRequest } from './connect'
import type { PooledConnection, SshPool } from './pool'
import { openShell, type ShellSession } from './session'
import { createOsc7Scanner } from './osc7'
import { RemoteFs } from './sftp'

export type TerminalSink = {
  /** 向渲染进程投递数据面消息；transfer 里的 ArrayBuffer 会按转移语义发出。 */
  post: (message: TerminalPortMessage, transfer?: ArrayBuffer[]) => void
  onCommand: (handler: (command: TerminalPortCommand) => void) => () => void
  /** 会话结束时关闭端口，释放渲染进程侧资源。 */
  close: () => void
}

export type OpenSessionRequest = {
  connect: ConnectRequest
  cols: number
  rows: number
  sink: TerminalSink
  /** 由调用方指定会话 id，便于先把终端端口交给渲染进程再建立会话。 */
  sessionId?: string
  /** 连接后执行的初始化命令（登录脚本），由设置里的每主机配置提供。 */
  initCommand?: string
}

type SessionRecord = {
  lease: PooledConnection
  shell: ShellSession
  sink: TerminalSink
  dispose: () => void
  fs?: RemoteFs
}

export type SessionManagerOptions = {
  /** 远端 shell 上报当前目录时回调（OSC 7）。 */
  onCwd?: (sessionId: string, path: string) => void
}

/**
 * 会话生命周期：一条占用（pool lease）+ 一个 shell 通道 + 一个终端端口。
 * 关闭顺序固定为 解绑端口 → 关通道 → 释放占用，避免连接被过早回收。
 */
export class SessionManager {
  private readonly sessions = new Map<string, SessionRecord>()

  constructor(
    private readonly pool: SshPool,
    private readonly options: SessionManagerOptions = {},
  ) {}

  get size(): number {
    return this.sessions.size
  }

  async open(request: OpenSessionRequest): Promise<string> {
    let lease: PooledConnection
    try {
      lease = await this.pool.acquire(request.connect)
    } catch (error) {
      // 连接没建立起来时，端口也必须关掉，否则渲染进程会挂着一个永远不会有输出的终端。
      request.sink.close()
      throw error
    }

    let closed = false
    let detachCommand: (() => void) | undefined
    let detachLost: (() => void) | undefined
    let shell: ShellSession | undefined
    const sessionId = request.sessionId ?? randomUUID()

    const finish = (message: TerminalPortMessage): void => {
      if (closed) return
      closed = true
      request.sink.post(message)
      detachCommand?.()
      detachLost?.()
      try {
        shell?.close()
      } catch {
        // 通道可能已经随连接一起断了。
      }
      try {
        this.sessions.get(sessionId)?.fs?.close()
      } catch {
        // SFTP 通道同上。
      }
      request.sink.close()
      lease.release()
      this.sessions.delete(sessionId)
    }

    try {
      const osc7 = createOsc7Scanner()
      shell = await openShell(lease.connection, {
        cols: request.cols,
        rows: request.rows,
        onOutput: (chunk) => {
          const data = chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength) as ArrayBuffer
          request.sink.post({ t: 'output', data }, [data])
          if (this.options.onCwd) {
            for (const path of osc7.push(chunk)) this.options.onCwd(sessionId, path)
          }
        },
        onEvent: (event) => {
          if (process.env['CMDPOWER_DEBUG']) {
            console.log('[session] event', JSON.stringify(event))
          }
          if (event.type === 'exit') {
            finish(event.signal ? { t: 'exit', code: event.code, signal: event.signal } : { t: 'exit', code: event.code })
            return
          }
          finish({ t: 'close', reason: event.reason })
        },
      })

      detachCommand = request.sink.onCommand((command) => {
        if (command.t === 'input') shell?.write(Buffer.from(command.data))
        else shell?.resize(command.cols, command.rows)
      })

      // 登录脚本不等用户输入：连接建立后立刻执行，等价于 XShell 的登录脚本。
      const initCommand = request.initCommand?.trim()
      if (initCommand) shell.write(`${initCommand}\r`)

      detachLost = lease.onLost(() => {
        finish({ t: 'close', reason: 'connection-lost' })
      })

      this.sessions.set(sessionId, {
        lease,
        shell,
        sink: request.sink,
        dispose: () => finish({ t: 'close', reason: 'local-closed' }),
      })

      return sessionId
    } catch (error) {
      detachCommand?.()
      detachLost?.()
      lease.release()
      request.sink.close()
      throw error
    }
  }

  close(sessionId: string): boolean {
    const record = this.sessions.get(sessionId)
    if (!record) return false
    record.dispose()
    return true
  }

  /** 取（或首次创建）该会话共享连接上的 SFTP 通道。文件面板按会话复用它。 */
  async remoteFs(sessionId: string): Promise<RemoteFs> {
    const record = this.sessions.get(sessionId)
    if (!record) throw new Error(`会话不存在: ${sessionId}`)
    if (!record.fs) record.fs = await RemoteFs.open(record.lease.connection)
    return record.fs
  }

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId)
  }

  /** 远端家目录，供 `~` 路径候选使用。 */
  async homeDir(sessionId: string): Promise<string> {
    const fs = await this.remoteFs(sessionId)
    return await fs.home()
  }

  closeAll(): void {
    for (const record of [...this.sessions.values()]) record.dispose()
    this.sessions.clear()
  }
}
