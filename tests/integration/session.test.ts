import { afterEach, describe, expect, it } from 'vitest'
import { connectHost } from '../../src/main/ssh/connect'
import { openShell, type ShellEvent } from '../../src/main/ssh/session'
import type { TestServer } from '../fixtures/ssh-server'
import {
  createHostHarness,
  delay,
  disposeHostHarness,
  passwordRequest,
  startServer,
  type HostHarness,
} from '../helpers/host-harness'

const servers: TestServer[] = []
const harnesses: HostHarness[] = []

async function setup(): Promise<{ server: TestServer; harness: HostHarness; connection: Awaited<ReturnType<typeof connectHost>> }> {
  const server = await startServer()
  servers.push(server)
  const harness = await createHostHarness()
  harnesses.push(harness)
  const connection = await connectHost(passwordRequest(server, harness))
  return { server, harness, connection }
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
  await Promise.all(harnesses.splice(0).map((harness) => disposeHostHarness(harness)))
})

describe('openShell', () => {
  it('按给定行列打开带 PTY 的 shell，并能双向收发', async () => {
    const { server, connection } = await setup()
    const output: string[] = []
    const events: ShellEvent[] = []

    const session = await openShell(connection, {
      cols: 120,
      rows: 32,
      onOutput: (chunk) => output.push(chunk.toString('utf8')),
      onEvent: (event) => events.push(event),
    })

    expect(server.stats().ptySizes).toEqual([{ cols: 120, rows: 32 }])

    session.write('hello-cmdpower')
    await delay(150)
    expect(output.join('')).toContain('hello-cmdpower')

    session.close()
    await delay(150)
    expect(events).toContainEqual({ type: 'close', reason: 'local-closed' })
    expect(session.closed).toBe(true)
    connection.end()
  })

  it('连续 resize 合并成一次 window-change 上报，且以最后一次尺寸为准', async () => {
    const { server, connection } = await setup()

    const session = await openShell(connection, {
      cols: 80,
      rows: 24,
      resizeDebounceMs: 60,
      onOutput: () => {},
      onEvent: () => {},
    })

    for (let index = 0; index < 10; index += 1) {
      session.resize(100 + index, 30 + index)
    }
    await delay(250)

    expect(server.stats().windowChanges).toEqual([{ cols: 109, rows: 39 }])
    session.close()
    connection.end()
  })

  it('尺寸非法时退化成 1x1 以上，不会把 0 传给远端', async () => {
    const { server, connection } = await setup()

    const session = await openShell(connection, {
      cols: 0,
      rows: Number.NaN,
      onOutput: () => {},
      onEvent: () => {},
    })

    expect(server.stats().ptySizes).toEqual([{ cols: 1, rows: 24 }])
    session.close()
    connection.end()
  })
})
