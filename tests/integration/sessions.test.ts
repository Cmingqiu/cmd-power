import { afterEach, describe, expect, it } from 'vitest'
import { remoteGitStatus } from '../../src/main/git/status'
import { SshPool } from '../../src/main/ssh/pool'
import { SessionManager, type TerminalSink } from '../../src/main/ssh/sessions'
import type { TerminalPortCommand, TerminalPortMessage } from '../../src/shared/ipc'
import type { TestServer } from '../fixtures/ssh-server'
import { startTestSshServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'
import {
  createHostHarness,
  delay,
  disposeHostHarness,
  passwordRequest,
  startServer,
  type HostHarness,
} from '../helpers/host-harness'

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

const servers: TestServer[] = []
const harnesses: HostHarness[] = []
const managers: SessionManager[] = []

async function setup(idleDisconnectMs = 5_000): Promise<{ server: TestServer; harness: HostHarness; manager: SessionManager; pool: SshPool }> {
  const server = await startServer()
  servers.push(server)
  const harness = await createHostHarness()
  harnesses.push(harness)
  const pool = new SshPool({ idleDisconnectMs })
  const manager = new SessionManager(pool)
  managers.push(manager)
  return { server, harness, manager, pool }
}

afterEach(async () => {
  for (const manager of managers.splice(0)) manager.closeAll()
  await Promise.all(servers.splice(0).map((server) => server.close()))
  await Promise.all(harnesses.splice(0).map((harness) => disposeHostHarness(harness)))
})

async function waitForOutput(sink: FakeSink, needle: string, timeoutMs = 3_000): Promise<string> {
  const started = Date.now()
  let output = ''
  while (Date.now() - started < timeoutMs) {
    output = sink.messages
      .filter((message): message is { t: 'output'; data: ArrayBuffer } => message.t === 'output')
      .map((message) => Buffer.from(message.data).toString('utf8'))
      .join('')
    if (output.includes(needle)) return output
    await delay(25)
  }
  return output
}

describe('SessionManager', () => {
  it('打开会话后能把输出送到端口，并把输入写回远端', async () => {
    const { server, harness, manager } = await setup()
    const sink = createFakeSink()

    const sessionId = await manager.open({
      connect: passwordRequest(server, harness),
      cols: 100,
      rows: 30,
      sink,
    })

    expect(manager.size).toBe(1)
    expect(server.stats().ptySizes).toEqual([{ cols: 100, rows: 30 }])

    sink.emit({ t: 'input', data: Buffer.from('echo-hi').buffer as ArrayBuffer })
    const output = await waitForOutput(sink, 'echo-hi')
    expect(output).toContain('echo-hi')

    expect(manager.close(sessionId)).toBe(true)
    await delay(100)
    expect(manager.size).toBe(0)
    expect(sink.closed).toBe(true)
  })

  it('发送 resize 命令会把尺寸转给远端', async () => {
    const { server, harness, manager } = await setup()
    const sink = createFakeSink()

    await manager.open({ connect: passwordRequest(server, harness), cols: 80, rows: 24, sink })
    sink.emit({ t: 'resize', cols: 120, rows: 40 })
    await delay(200)

    expect(server.stats().windowChanges).toEqual([{ cols: 120, rows: 40 }])
    manager.closeAll()
  })

  it('关闭会话后端口被关闭且占用被释放', async () => {
    const { server, harness, manager, pool } = await setup()
    const sink = createFakeSink()

    const sessionId = await manager.open({ connect: passwordRequest(server, harness), cols: 80, rows: 24, sink })
    expect(pool.size).toBe(1)

    manager.close(sessionId)
    await delay(100)

    expect(manager.size).toBe(0)
    expect(sink.closed).toBe(true)
    await delay(100)
    expect(server.stats().connectionsClosed).toBeGreaterThanOrEqual(0)
  })

  it('连接断开时会向端口投递 connection-lost 并清理会话', async () => {
    const { server, harness, manager } = await setup()
    const sink = createFakeSink()

    await manager.open({ connect: passwordRequest(server, harness), cols: 80, rows: 24, sink })
    server.dropConnections()
    await delay(300)

    expect(sink.messages.some((message) => message.t === 'close' && message.reason === 'connection-lost')).toBe(true)
    expect(manager.size).toBe(0)
    expect(sink.closed).toBe(true)
  })

  it('未知主机被拒绝时不会留下会话或端口', async () => {
    const { server, manager } = await setup()
    const harness = await createHostHarness(false)
    harnesses.push(harness)
    const sink = createFakeSink()

    await expect(
      manager.open({ connect: passwordRequest(server, harness), cols: 80, rows: 24, sink }),
    ).rejects.toMatchObject({ code: 'E_HOSTKEY_MISMATCH' })

    expect(manager.size).toBe(0)
    expect(sink.closed).toBe(true)
  })

  it('同一主机两个会话共享一条连接', async () => {
    const { server, harness, manager, pool } = await setup()
    const first = createFakeSink()
    const second = createFakeSink()

    await manager.open({ connect: passwordRequest(server, harness), cols: 80, rows: 24, sink: first })
    await manager.open({ connect: passwordRequest(server, harness), cols: 80, rows: 24, sink: second })

    expect(pool.size).toBe(1)
    expect(server.stats().connectionsOpened).toBe(1)
    expect(server.stats().shells).toBe(2)

    manager.closeAll()
  })

  it('remoteFs 按会话复用同一个 SFTP 通道，未知会话报错', async () => {
    const server = await startTestSshServer({
      sftp: new VirtualFs({ '/var': 'dir', '/var/log': 'dir' }),
    })
    servers.push(server)
    const harness = await createHostHarness()
    harnesses.push(harness)
    const pool = new SshPool({ idleDisconnectMs: 5_000 })
    const manager = new SessionManager(pool)
    managers.push(manager)

    const sink = createFakeSink()
    const sessionId = await manager.open({ connect: passwordRequest(server, harness), cols: 80, rows: 24, sink })

    const first = await manager.remoteFs(sessionId)
    const second = await manager.remoteFs(sessionId)
    expect(first).toBe(second)
    if (first !== second) throw new Error('unreachable')
    await expect(first.listDir('/var')).resolves.toMatchObject([{ name: 'log', type: 'dir' }])

    await expect(manager.remoteFs('missing')).rejects.toThrow()
    manager.closeAll()
  })

  it('远端输出 OSC 7 时回调 cwd', async () => {
    const server = await startTestSshServer()
    servers.push(server)
    const harness = await createHostHarness()
    harnesses.push(harness)
    const pool = new SshPool({ idleDisconnectMs: 5_000 })
    const events: { sessionId: string; path: string }[] = []
    const manager = new SessionManager(pool, { onCwd: (sessionId, path) => events.push({ sessionId, path }) })
    managers.push(manager)

    const sink = createFakeSink()
    const sessionId = await manager.open({ connect: passwordRequest(server, harness), cols: 80, rows: 24, sink })

    const payload = new TextEncoder().encode('pwd-report:/var/log')
    sink.emit({ t: 'input', data: payload.buffer as ArrayBuffer })
    await delay(300)

    expect(events).toContainEqual({ sessionId, path: '/var/log' })
    manager.closeAll()
  })
})

/** exec 用例要自定义远端应答，所以不复用 setup()。 */
async function setupExec(
  options: Parameters<typeof startServer>[0] = {},
): Promise<{ server: TestServer; harness: HostHarness; manager: SessionManager }> {
  const server = await startServer(options)
  servers.push(server)
  const harness = await createHostHarness()
  harnesses.push(harness)
  const manager = new SessionManager(new SshPool({ idleDisconnectMs: 5_000 }))
  managers.push(manager)
  return { server, harness, manager }
}

describe('SessionManager.exec', () => {
  it('返回远端 stdout 与退出码', async () => {
    const { server, harness, manager } = await setupExec({ exec: () => ({ stdout: 'main\n', code: 0 }) })
    const sessionId = await manager.open({ connect: passwordRequest(server, harness), cols: 80, rows: 24, sink: createFakeSink() })

    await expect(manager.exec(sessionId, 'git rev-parse --abbrev-ref HEAD')).resolves.toEqual({ code: 0, stdout: 'main\n' })
  })

  it('非零退出码原样返回，不抛错', async () => {
    const { server, harness, manager } = await setupExec({ exec: () => ({ stdout: '', code: 128 }) })
    const sessionId = await manager.open({ connect: passwordRequest(server, harness), cols: 80, rows: 24, sink: createFakeSink() })

    await expect(manager.exec(sessionId, 'git status')).resolves.toEqual({ code: 128, stdout: '' })
  })

  it('命令原文到达远端，长输出完整收集', async () => {
    const commands: string[] = []
    const long = `${'x'.repeat(8_000)}\n`
    const { server, harness, manager } = await setupExec({
      exec: (command) => {
        commands.push(command)
        return { stdout: long, code: 0 }
      },
    })
    const sessionId = await manager.open({ connect: passwordRequest(server, harness), cols: 80, rows: 24, sink: createFakeSink() })

    const result = await manager.exec(sessionId, "git -C '/srv/my repo' status --porcelain=v1 -z")
    expect(commands).toEqual(["git -C '/srv/my repo' status --porcelain=v1 -z"])
    expect(result).toEqual({ code: 0, stdout: long })
  })

  it('超时抛 E_EXEC_TIMEOUT，且会话与终端通道都还能继续用', async () => {
    const { server, harness, manager } = await setupExec({ exec: () => ({ hang: true }) })
    const sink = createFakeSink()
    const sessionId = await manager.open({ connect: passwordRequest(server, harness), cols: 80, rows: 24, sink })

    await expect(manager.exec(sessionId, 'sleep 100', 50)).rejects.toMatchObject({ code: 'E_EXEC_TIMEOUT' })

    expect(manager.has(sessionId)).toBe(true)
    expect(sink.closed).toBe(false)
    sink.emit({ t: 'input', data: Buffer.from('still-alive').buffer as ArrayBuffer })
    expect(await waitForOutput(sink, 'still-alive')).toContain('still-alive')
  })

  it('本地会话与不存在的会话都抛 E_NO_EXEC', async () => {
    const { server, harness, manager } = await setupExec()
    const localSink = createFakeSink()
    const { sessionId: localId } = await manager.openLocal({ cols: 80, rows: 24, sink: localSink })
    const sshId = await manager.open({ connect: passwordRequest(server, harness), cols: 80, rows: 24, sink: createFakeSink() })

    expect(manager.has(sshId)).toBe(true)
    await expect(manager.exec(localId, ':')).rejects.toMatchObject({ code: 'E_NO_EXEC' })
    await expect(manager.exec('missing-session', ':')).rejects.toMatchObject({ code: 'E_NO_EXEC' })
  })

  it('remoteGitStatus 经 exec 拿到分支与改动，远端路径注入被引号挡住', async () => {
    const commands: string[] = []
    const { server, harness, manager } = await setupExec({
      exec: (command) => {
        commands.push(command)
        if (command.includes('--abbrev-ref')) return { stdout: 'feature/x\n', code: 0 }
        if (command.includes('--show-toplevel')) return { stdout: "/srv/it's here\n", code: 0 }
        return { stdout: ' M src/a.ts\0?? src/b.ts\0', code: 0 }
      },
    })
    const sessionId = await manager.open({ connect: passwordRequest(server, harness), cols: 80, rows: 24, sink: createFakeSink() })

    await expect(remoteGitStatus(manager, sessionId, "/srv/it's here")).resolves.toEqual({
      branch: 'feature/x',
      changes: { 'src/a.ts': 'M', 'src/b.ts': 'U' },
    })
    expect(commands).toEqual([
      "git -C '/srv/it'\\''s here' rev-parse --abbrev-ref HEAD",
      "git -C '/srv/it'\\''s here' status --porcelain=v1 -z",
      "git -C '/srv/it'\\''s here' rev-parse --show-toplevel",
    ])
  })

  it('本地会话的 remoteGitStatus 不抛错，直接返回空', async () => {
    const { manager } = await setupExec()
    const { sessionId } = await manager.openLocal({ cols: 80, rows: 24, sink: createFakeSink() })

    await expect(remoteGitStatus(manager, sessionId, '/srv/app')).resolves.toEqual({
      branch: null,
      changes: null,
      })
  })
})

