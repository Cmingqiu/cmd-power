import { afterEach, describe, expect, it } from 'vitest'
import { SshPool } from '../../src/main/ssh/pool'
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
const pools: SshPool[] = []

async function setup(idleDisconnectMs = 80): Promise<{ server: TestServer; harness: HostHarness; pool: SshPool }> {
  const server = await startServer()
  servers.push(server)
  const harness = await createHostHarness()
  harnesses.push(harness)
  const pool = new SshPool({ idleDisconnectMs })
  pools.push(pool)
  return { server, harness, pool }
}

afterEach(async () => {
  for (const pool of pools.splice(0)) pool.dispose()
  await Promise.all(servers.splice(0).map((server) => server.close()))
  await Promise.all(harnesses.splice(0).map((harness) => disposeHostHarness(harness)))
})

describe('SshPool', () => {
  it('同一主机多次占用只建立一条连接', async () => {
    const { server, harness, pool } = await setup()

    const first = await pool.acquire(passwordRequest(server, harness))
    const second = await pool.acquire(passwordRequest(server, harness))
    const third = await pool.acquire(passwordRequest(server, harness))

    expect(server.stats().connectionsOpened).toBe(1)
    expect(pool.size).toBe(1)

    first.release()
    second.release()
    third.release()
  })

  it('最后一个占用释放后，空闲超时才断开连接', async () => {
    const { server, harness, pool } = await setup(120)

    const lease = await pool.acquire(passwordRequest(server, harness))
    lease.release()

    await delay(40)
    expect(server.stats().connectionsClosed).toBe(0)

    await delay(250)
    expect(server.stats().connectionsClosed).toBe(1)
    expect(pool.size).toBe(0)
  })

  it('空闲期内再次占用会复用同一条连接，不触发新连接', async () => {
    const { server, harness, pool } = await setup(200)

    const first = await pool.acquire(passwordRequest(server, harness))
    first.release()
    await delay(50)

    const second = await pool.acquire(passwordRequest(server, harness))
    expect(server.stats().connectionsOpened).toBe(1)
    second.release()
  })

  it('连接断开时通知所有持有者，并允许重新建立连接', async () => {
    const { server, harness, pool } = await setup(5_000)

    const lease = await pool.acquire(passwordRequest(server, harness))
    let lostCount = 0
    lease.onLost(() => {
      lostCount += 1
    })

    server.dropConnections()
    await delay(200)

    expect(lostCount).toBe(1)
    expect(pool.size).toBe(0)

    const again = await pool.acquire(passwordRequest(server, harness))
    expect(server.stats().connectionsOpened).toBe(2)
    again.release()
  })

  it('dispose 后池被清空', async () => {
    const { server, harness, pool } = await setup()

    const lease = await pool.acquire(passwordRequest(server, harness))
    pool.dispose()

    expect(pool.size).toBe(0)
    lease.release()
    await delay(100)
    expect(server.stats().connectionsClosed).toBeGreaterThanOrEqual(1)
  })
})
