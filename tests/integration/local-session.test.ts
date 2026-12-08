import { homedir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { SshPool } from '../../src/main/ssh/pool'
import { SessionManager, type TerminalSink } from '../../src/main/ssh/sessions'
import type { TerminalPortCommand, TerminalPortMessage } from '../../src/shared/ipc'

/** 真 PTY 只在 Windows 上跑：其他平台的预编译不在这里承诺。 */
const describeOnWindows = process.platform === 'win32' ? describe : describe.skip

type FakeSink = TerminalSink & {
  messages: TerminalPortMessage[]
  emit: (command: TerminalPortCommand) => void
  closed: boolean
}

function createFakeSink(): FakeSink {
  const messages: TerminalPortMessage[] = []
  const handlers = new Set<(command: TerminalPortCommand) => void>()
  const sink: FakeSink = {
    messages,
    closed: false,
    post: (message) => {
      messages.push(message)
    },
    onCommand: (handler) => {
      handlers.add(handler)
      return () => handlers.delete(handler)
    },
    close: () => {
      sink.closed = true
    },
    emit: (command) => {
      for (const handler of handlers) handler(command)
    },
  }
  return sink
}

function textInput(text: string): TerminalPortCommand {
  const bytes = new TextEncoder().encode(text)
  return { t: 'input', data: bytes.buffer }
}

function outputText(sink: FakeSink): string {
  return sink.messages
    .filter((message): message is { t: 'output'; data: ArrayBuffer } => message.t === 'output')
    .map((message) => Buffer.from(message.data).toString('utf8'))
    .join('')
}

async function waitForOutput(sink: FakeSink, needle: string, timeoutMs = 10_000): Promise<string> {
  const started = Date.now()
  let output = ''
  while (Date.now() - started < timeoutMs) {
    output = outputText(sink)
    if (output.includes(needle)) return output
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return output
}

const managers: SessionManager[] = []

function createManager(): SessionManager {
  const manager = new SessionManager(new SshPool())
  managers.push(manager)
  return manager
}

afterEach(() => {
  for (const manager of managers.splice(0)) manager.closeAll()
})

describeOnWindows('SessionManager 本地会话', () => {
  it('起真 PTY：输入命令能在输出里看到标记，关闭后会话与端口一并收掉', async () => {
    const manager = createManager()
    const sink = createFakeSink()

    const { sessionId, shellName } = await manager.openLocal({ cols: 100, rows: 30, sink })
    expect(sessionId).toBeTruthy()
    expect(['pwsh', 'powershell', 'cmd']).toContain(shellName)
    expect(manager.size).toBe(1)

    sink.emit(textInput('echo local-marker\r'))
    expect(await waitForOutput(sink, 'local-marker')).toContain('local-marker')

    sink.emit({ t: 'resize', cols: 120, rows: 40 })
    expect(manager.close(sessionId)).toBe(true)
    expect(manager.size).toBe(0)
    expect(sink.closed).toBe(true)
  })

  it('shell 退出时投递 exit 事件与退出码，会话记录随即消失', async () => {
    const manager = createManager()
    const sink = createFakeSink()

    await manager.openLocal({ cols: 80, rows: 24, sink })
    sink.emit(textInput('exit\r'))

    const started = Date.now()
    while (Date.now() - started < 10_000 && !sink.messages.some((message) => message.t === 'exit')) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }

    const exit = sink.messages.find((message) => message.t === 'exit')
    expect(exit).toMatchObject({ t: 'exit', code: 0 })
    expect(manager.size).toBe(0)
    expect(sink.closed).toBe(true)
  })

  it('本地会话没有 SFTP：homeDir 用本机家目录，目录操作报不支持', async () => {
    const manager = createManager()
    const sink = createFakeSink()
    const { sessionId } = await manager.openLocal({ cols: 80, rows: 24, sink })

    expect(await manager.homeDir(sessionId)).toBe(homedir())
    await expect(manager.remoteFs(sessionId)).rejects.toMatchObject({ code: 'E_SFTP_UNSUPPORTED' })

    manager.close(sessionId)
    expect(manager.size).toBe(0)
  })
})
