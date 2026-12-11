import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import type { ClientChannel } from 'ssh2'
import type { TerminalPortCommand, TerminalPortMessage } from '../../shared/ipc'
import { openLocalShell } from '../local/shell'
import type { ConnectRequest } from './connect'
import type { PooledConnection, SshPool } from './pool'
import { openShell, type ShellEvent, type ShellSession } from './session'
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
  /** 会话启动时的工作目录：终端不上报 OSC 7 时上下文栏用它降级。 */
  cwd: string
}

/** 会话记录按来源区分：SSH 会话必有连接占用（SFTP 也挂在它上面），本地会话没有。 */
type SessionRecord =
  | { kind: 'ssh'; lease: PooledConnection; fs?: RemoteFs; dispose: () => void }
  | { kind: 'local'; dispose: () => void }

export type SessionManagerOptions = {
  /** 远端 shell 上报当前目录时回调（OSC 7）。 */
  onCwd?: (sessionId: string, path: string) => void
}

export type ExecErrorCode = 'E_EXEC_TIMEOUT' | 'E_NO_EXEC'

/** 远端执行的失败形态与 ConnectError/SftpError 一致：界面与上层按 code 判断，不解析文案。 */
export class ExecError extends Error {
  constructor(
    readonly code: ExecErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'ExecError'
  }
}

/** shell 事件 → 终端数据面的终态消息：SSH 与本地会话共用同一映射。 */
function portEvent(event: ShellEvent): TerminalPortMessage {
  if (event.type === 'exit') {
    return event.signal ? { t: 'exit', code: event.code, signal: event.signal } : { t: 'exit', code: event.code }
  }
  return { t: 'close', reason: event.reason }
}

/** 把端口上的输入/resize 命令接到 shell：每次都取当前实例，shell 尚未就绪或已关闭时静默丢弃。 */
function attachCommands(sink: TerminalSink, shell: () => ShellSession | undefined): () => void {
  return sink.onCommand((command: TerminalPortCommand) => {
    const current = shell()
    if (!current) return
    if (command.t === 'input') current.write(Buffer.from(command.data))
    else current.resize(command.cols, command.rows)
  })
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
      const record = this.sessions.get(sessionId)
      this.conclude(sessionId, message, {
        sink: request.sink,
        detach: () => {
          detachCommand?.()
          detachLost?.()
        },
        shell,
        fs: record?.kind === 'ssh' ? record.fs : undefined,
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
          finish(portEvent(event))
        },
      })

      detachCommand = attachCommands(request.sink, () => shell)

      // 登录脚本不等用户输入：连接建立后立刻执行，等价于 XShell 的登录脚本。
      const initCommand = request.initCommand?.trim()
      if (initCommand) shell.write(`${initCommand}\r`)

      detachLost = lease.onLost(() => {
        finish({ t: 'close', reason: 'connection-lost' })
      })

      this.remember(sessionId, {
        kind: 'ssh',
        lease,
        dispose: () => finish({ t: 'close', reason: 'local-closed' }),
      }, closed)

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
          finish(portEvent(event))
        },
      })
      shell = local

      detachCommand = attachCommands(request.sink, () => shell)

      this.remember(sessionId, {
        kind: 'local',
        dispose: () => finish({ t: 'close', reason: 'local-closed' }),
      }, closed)

      return { sessionId, shellName: local.name, cwd: local.cwd }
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
    if (!record.fs) record.fs = await RemoteFs.open(record.lease.connection)
    return record.fs
  }

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId)
  }

  /**
   * 在会话所属连接上执行一条命令，供主进程内部模块（git 状态、RTT 探测）使用，不暴露给渲染进程。
   * 走独立的 client.exec 通道，不与交互式 shell 抢输入；超时只关这条通道，会话本身不受影响。
   */
  async exec(sessionId: string, command: string, timeoutMs = 3000): Promise<{ code: number | null; stdout: string }> {
    const record = this.sessions.get(sessionId)
    // E_NO_EXEC 同时覆盖「没有会话」与「本地会话」：调用方对两者的处理一致（返回空结果）。
    if (!record || record.kind === 'local') throw new ExecError('E_NO_EXEC', `会话不支持远端执行: ${sessionId}`)

    return await new Promise((resolve, reject) => {
      let settled = false
      let stdout = ''
      let code: number | null = null
      let channel: ClientChannel | undefined
      const settle = (finish: () => void): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        finish()
      }
      const timer = setTimeout(() => {
        settle(() => reject(new ExecError('E_EXEC_TIMEOUT', `远端命令超时: ${command}`)))
        // 只关通道，不碰会话的 shell 与连接占用。
        channel?.close()
      }, timeoutMs)

      record.lease.connection.client.exec(command, (error, stream) => {
        if (error) {
          settle(() => reject(error))
          return
        }
        if (settled) {
          // 超时先到、通道随后才建好：立刻关掉，避免留下无人读取的通道。
          stream.close()
          return
        }
        channel = stream
        stream.on('data', (chunk: Buffer) => {
          stdout += chunk.toString('utf8')
        })
        // 服务端可能把诊断信息单独走 stderr；合并进 stdout，非零退出时调用方能拿到原因。
        stream.stderr.on('data', (chunk: Buffer) => {
          stdout += chunk.toString('utf8')
        })
        stream.on('exit', (exitCode: number | null) => {
          code = exitCode
        })
        // 以 close 为准而不是 exit：close 之后才保证 data 已经收全。
        stream.on('close', () => {
          settle(() => resolve({ code, stdout }))
        })
        stream.on('error', (streamError: Error) => {
          settle(() => reject(streamError))
        })
      })
    })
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

  /** 登记会话；shell 可能在登记前就已退出，这时 finish 已经跑过，不能再留下一条死记录。 */
  private remember(sessionId: string, record: SessionRecord, closed: boolean): void {
    this.sessions.set(sessionId, record)
    if (closed) this.sessions.delete(sessionId)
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
