import type { ClientChannel } from 'ssh2'
import { ConnectError as ConnectErrorClass, type SshConnection } from './connect'
import { classifyConnectError } from './errors'

export type ShellEvent =
  | { type: 'exit'; code: number | null; signal?: string }
  | { type: 'close'; reason: 'remote-closed' | 'local-closed' | 'connection-lost' }

export type OpenShellOptions = {
  term?: string
  cols: number
  rows: number
  onOutput: (chunk: Buffer) => void
  onEvent: (event: ShellEvent) => void
  /** 连续尺寸变化的合并窗口，默认 50ms。 */
  resizeDebounceMs?: number
}

export type ShellSession = {
  write: (data: Buffer | string) => void
  resize: (cols: number, rows: number) => void
  close: () => void
  readonly closed: boolean
}

/** 打开一个带 PTY 的 shell 通道。尺寸变化按窗口合并后再上报，避免拖动窗口刷爆远端。 */
export async function openShell(connection: SshConnection, options: OpenShellOptions): Promise<ShellSession> {
  const { cols, rows } = normalizeSize(options.cols, options.rows)
  const debounceMs = options.resizeDebounceMs ?? 50

  const stream = await new Promise<ClientChannel>((resolve, reject) => {
    connection.client.shell({ term: options.term ?? 'xterm-256color', cols, rows }, (error, channel) => {
      if (error) {
        reject(new ConnectErrorClass({ code: classifyConnectError(error), message: error.message }))
        return
      }
      resolve(channel)
    })
  })

  let closed = false
  let pendingSize: { cols: number; rows: number } | undefined
  let flushTimer: NodeJS.Timeout | undefined
  let localClose = false

  const flushResize = (): void => {
    flushTimer = undefined
    if (!pendingSize || closed) return
    const size = pendingSize
    pendingSize = undefined
    stream.setWindow(size.rows, size.cols, 0, 0)
  }

  stream.on('data', (chunk: Buffer) => {
    options.onOutput(chunk)
  })

  stream.on('exit', (code: number | null, signal?: string) => {
    options.onEvent(signal ? { type: 'exit', code, signal } : { type: 'exit', code })
  })

  stream.on('close', () => {
    if (closed) return
    closed = true
    if (flushTimer) clearTimeout(flushTimer)
    options.onEvent({ type: 'close', reason: localClose ? 'local-closed' : 'remote-closed' })
  })

  stream.on('error', () => {
    if (closed) return
    closed = true
    if (flushTimer) clearTimeout(flushTimer)
    options.onEvent({ type: 'close', reason: 'connection-lost' })
  })

  return {
    write(data) {
      if (closed || !stream.writable) return
      stream.write(typeof data === 'string' ? Buffer.from(data, 'utf8') : data)
    },
    resize(nextCols, nextRows) {
      if (closed) return
      pendingSize = normalizeSize(nextCols, nextRows)
      if (flushTimer) return
      flushTimer = setTimeout(flushResize, debounceMs)
    },
    close() {
      if (closed) return
      localClose = true
      if (flushTimer) {
        clearTimeout(flushTimer)
        flushTimer = undefined
      }
      stream.close()
    },
    get closed() {
      return closed
    },
  }
}

/** 行列数至少为 1，否则远端会把终端尺寸当成 0 处理。 */
function normalizeSize(cols: number, rows: number): { cols: number; rows: number } {
  return {
    cols: Number.isFinite(cols) ? Math.max(1, Math.floor(cols)) : 80,
    rows: Number.isFinite(rows) ? Math.max(1, Math.floor(rows)) : 24,
  }
}
