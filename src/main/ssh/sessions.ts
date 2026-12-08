import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import type { TerminalPortCommand, TerminalPortMessage } from '../../shared/ipc'
import { openLocalShell } from '../local/shell'
import type { ConnectRequest } from './connect'
import type { PooledConnection, SshPool } from './pool'
import { openShell, type ShellSession } from './session'
import { createOsc7Scanner } from './osc7'
import { RemoteFs, SftpError } from './sftp'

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

export type OpenLocalSessionRequest = {
  cols: number
  rows: number
  sink: TerminalSink
  /** 由调用方指定会话 id，便于先把终端端口交给渲染进程再起 shell。 */
  sessionId?: string
  /** 设置里的自定义 shell；空串按 pwsh → powershell → cmd 探测。 */
  localShell?: string
  localShellArgs?: string
}

export type OpenLocalSessionResult = {
  sessionId: string
  /** 实际运行的 shell 名（pwsh / powershell / cmd / 自定义文件名），状态栏显示用。 */
  shellName: string
}

type SessionRecord = {
  kind: 'ssh' | 'local'
  dispose: () => void
  /** 仅 SSH 会话：连接占用与按会话复用的 SFTP 通道。 */
  lease?: PooledConnection
  fs?: RemoteFs
}

export type SessionManagerOptions = {
  /** 远端 shell 上报当前目录时回调（OSC 7）。 */
  onCwd?: (sessionId: string, path: string) => void
}

/**
 * 会话生命周期：一条占用（pool lease）+ 一个 shell 通道 + 一个终端端口；本地会话没有占用与 SFTP。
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

    const sessionId = request.sessionId ?? randomUUID()
    let closed = false
    let shell: ShellSession | undefined
    let detachCommand: (() => void) | undefined
    let detachLost: (() => void) | undefined

    const finish = (message: TerminalPortMessage): void => {
      if (closed) return
      closed = true
      this.conclude(sessionId, message, {
        sink: request.sink,
        detach: () => {
          detachCommand?.()
          detachLost?.()
        },
        shell,
        fs: this.sessions.get(sessionId)?.fs,
        lease,
      })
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
        kind: 'ssh',
        lease,
        dispose: () => finish({ t: 'close', reason: 'local-closed' }),
      })
      // shell 可能在登记前就退出：finish 已经跑过时不能再留下一条死记录。
      if (closed) this.sessions.delete(sessionId)

      return sessionId
    } catch (error) {
      detachCommand?.()
      detachLost?.()
      lease.release()
      request.sink.close()
      throw error
    }
  }

  /** 起一个本地 PTY 会话：与 SSH 会话共用终端端口协议与关闭顺序，没有连接占用/SFTP/OSC 7。 */
  async openLocal(request: OpenLocalSessionRequest): Promise<OpenLocalSessionResult> {
    const sessionId = request.sessionId ?? randomUUID()
    let closed = false
    let shell: ShellSession | undefined
    let detachCommand: (() => void) | undefined

    const finish = (message: TerminalPortMessage): void => {
      if (closed) return
      closed = true
      this.conclude(sessionId, message, {
        sink: request.sink,
        detach: () => detachCommand?.(),
        shell,
      })
    }

    try {
      const local = await openLocalShell({
        cols: request.cols,
        rows: request.rows,
        localShell: request.localShell,
        localShellArgs: request.localShellArgs,
        onOutput: (chunk) => {
          const data = chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength) as ArrayBuffer
          request.sink.post({ t: 'output', data }, [data])
        },
        onEvent: (event) => {
          if (event.type === 'exit') {
            finish(event.signal ? { t: 'exit', code: event.code, signal: event.signal } : { t: 'exit', code: event.code })
            return
          }
          finish({ t: 'close', reason: event.reason })
        },
      })
      shell = local

      detachCommand = request.sink.onCommand((command) => {
        if (command.t === 'input') local.write(Buffer.from(command.data))
        else local.resize(command.cols, command.rows)
      })

      this.sessions.set(sessionId, {
        kind: 'local',
        dispose: () => finish({ t: 'close', reason: 'local-closed' }),
      })
      // shell 可能在登记前就退出：finish 已经跑过时不能再留下一条死记录。
      if (closed) this.sessions.delete(sessionId)

      return { sessionId, shellName: local.name }
    } catch (error) {
      detachCommand?.()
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
    if (record.kind === 'local') throw new SftpError('E_SFTP_UNSUPPORTED', '本地终端没有远端文件系统')
    const { lease } = record
    if (!lease) throw new SftpError('E_SFTP_UNSUPPORTED', '该会话没有可用的连接')
    if (!record.fs) record.fs = await RemoteFs.open(lease.connection)
    return record.fs
  }

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId)
  }

  /** 家目录：本地会话取本机家目录，供 `~` 路径候选使用；SSH 会话走远端 realpath。 */
  async homeDir(sessionId: string): Promise<string> {
    const record = this.sessions.get(sessionId)
    if (record?.kind === 'local') return homedir()
    const fs = await this.remoteFs(sessionId)
    return await fs.home()
  }

  closeAll(): void {
    for (const record of [...this.sessions.values()]) record.dispose()
    this.sessions.clear()
  }

  /**
   * 会话收尾的唯一实现：投递终态 → 解绑命令 → 关通道 → 关 SFTP → 关端口 → 释放占用 → 删表。
   * 调用方负责「只执行一次」的判断（各自闭包里的 closed 标志）。
   */
  private conclude(
    sessionId: string,
    message: TerminalPortMessage,
    parts: {
      sink: TerminalSink
      detach?: () => void
      shell?: ShellSession
      fs?: RemoteFs
      lease?: PooledConnection
    },
  ): void {
    parts.sink.post(message)
    parts.detach?.()
    try {
      parts.shell?.close()
    } catch {
      // 通道可能已经随进程/连接一起断了。
    }
    try {
      parts.fs?.close()
    } catch {
      // SFTP 通道同上。
    }
    parts.sink.close()
    parts.lease?.release()
    this.sessions.delete(sessionId)
  }
}
