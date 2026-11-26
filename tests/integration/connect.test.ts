import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Client } from 'ssh2'
import { afterEach, describe, expect, it } from 'vitest'
import { connectHost, ConnectError, type HostKeyPolicy, type HostKeyPrompt } from '../../src/main/ssh/connect'
import { hostPattern, KnownHostsFile } from '../../src/main/ssh/known-hosts'
import { createClientKeyPair, startTestSshServer, type TestServer } from '../fixtures/ssh-server'

type Harness = {
  directory: string
  knownHosts: KnownHostsFile
  policy: HostKeyPolicy
  prompts: HostKeyPrompt[]
}

const harnesses: Harness[] = []
const servers: TestServer[] = []

async function createHarness(acceptUnknownHost = true): Promise<Harness> {
  const directory = await mkdtemp(join(tmpdir(), 'cmdpower-connect-'))
  const knownHosts = new KnownHostsFile(join(directory, 'known_hosts'))
  const prompts: HostKeyPrompt[] = []
  const policy: HostKeyPolicy = {
    knownHosts,
    confirmUnknownHost: async (prompt) => {
      prompts.push(prompt)
      return acceptUnknownHost
    },
  }
  const harness = { directory, knownHosts, policy, prompts }
  harnesses.push(harness)
  return harness
}

function exec(client: Client, command: string): Promise<string> {
  return new Promise((resolve, reject) => {
    client.exec(command, (error, stream) => {
      if (error) {
        reject(error)
        return
      }
      let output = ''
      stream.on('data', (data: Buffer) => {
        output += data.toString('utf8')
      })
      stream.on('close', () => resolve(output))
      stream.on('error', reject)
    })
  })
}

async function startServer(options: Parameters<typeof startTestSshServer>[0] = {}): Promise<TestServer> {
  const server = await startTestSshServer(options)
  servers.push(server)
  return server
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
  await Promise.all(harnesses.splice(0).map((harness) => rm(harness.directory, { recursive: true, force: true })))
})

describe('connectHost', () => {
  it('密码认证成功后可以执行命令', async () => {
    const server = await startServer()
    const harness = await createHarness()

    const connection = await connectHost({
      host: '127.0.0.1',
      port: server.port,
      username: 'tester',
      auth: { kind: 'password', password: 'test-password' },
      hostKeyPolicy: harness.policy,
    })

    await expect(exec(connection.client, 'whoami')).resolves.toBe('exec:whoami\n')
    connection.end()
  })

  it('密码错误时抛出 E_AUTH_REJECTED', async () => {
    const server = await startServer()
    const harness = await createHarness()

    await expect(
      connectHost({
        host: '127.0.0.1',
        port: server.port,
        username: 'tester',
        auth: { kind: 'password', password: 'wrong' },
        hostKeyPolicy: harness.policy,
      }),
    ).rejects.toMatchObject({ name: 'ConnectError', code: 'E_AUTH_REJECTED' })
  })

  it('私钥认证可以连上', async () => {
    const { privateKeyPem } = createClientKeyPair()
    const server = await startServer({ clientKeyPem: privateKeyPem })
    const harness = await createHarness()

    const connection = await connectHost({
      host: '127.0.0.1',
      port: server.port,
      username: 'tester',
      auth: { kind: 'privateKey', privateKey: privateKeyPem },
      hostKeyPolicy: harness.policy,
    })

    await expect(exec(connection.client, 'ok')).resolves.toBe('exec:ok\n')
    connection.end()
  })

  it('交互式认证（keyboard-interactive）可以连上', async () => {
    const server = await startServer()
    const harness = await createHarness()
    const asked: string[] = []

    const connection = await connectHost({
      host: '127.0.0.1',
      port: server.port,
      username: 'tester',
      auth: { kind: 'keyboardInteractive', password: 'test-password' },
      hostKeyPolicy: harness.policy,
      answerKeyboardInteractive: async (request) => {
        expect(request.prompts.every((prompt) => prompt.echo === false)).toBe(true)
        asked.push(...request.prompts.map((prompt) => prompt.prompt))
        return ['test-password']
      },
    })

    expect(asked.length).toBeGreaterThan(0)
    await expect(exec(connection.client, 'ok')).resolves.toBe('exec:ok\n')
    connection.end()
  })

  it('未知主机只询问一次，确认后写入 known_hosts 并复用', async () => {
    const server = await startServer()
    const harness = await createHarness()

    const first = await connectHost({
      host: '127.0.0.1',
      port: server.port,
      username: 'tester',
      auth: { kind: 'password', password: 'test-password' },
      hostKeyPolicy: harness.policy,
    })
    first.end()

    expect(harness.prompts).toHaveLength(1)
    expect(harness.prompts[0]?.pattern).toBe(hostPattern('127.0.0.1', server.port))
    expect(harness.prompts[0]?.fingerprint).toMatch(/^SHA256:/)
    await expect(harness.knownHosts.find(hostPattern('127.0.0.1', server.port))).resolves.toBeDefined()

    const second = await connectHost({
      host: '127.0.0.1',
      port: server.port,
      username: 'tester',
      auth: { kind: 'password', password: 'test-password' },
      hostKeyPolicy: harness.policy,
    })
    second.end()

    expect(harness.prompts).toHaveLength(1)
  })

  it('用户拒绝未记录的主机时连接失败且不落盘', async () => {
    const server = await startServer()
    const harness = await createHarness(false)

    await expect(
      connectHost({
        host: '127.0.0.1',
        port: server.port,
        username: 'tester',
        auth: { kind: 'password', password: 'test-password' },
        hostKeyPolicy: harness.policy,
      }),
    ).rejects.toMatchObject({ code: 'E_HOSTKEY_MISMATCH' })

    await expect(harness.knownHosts.list()).resolves.toEqual([])
  })

  it('已记录主机返回不同公钥时直接阻断，且不询问用户', async () => {
    const server = await startServer()
    const harness = await createHarness()
    const pattern = hostPattern('127.0.0.1', server.port)

    await harness.knownHosts.upsert({ host: pattern, keyType: 'ssh-rsa', keyBase64: 'WRONG-KEY' })

    await expect(
      connectHost({
        host: '127.0.0.1',
        port: server.port,
        username: 'tester',
        auth: { kind: 'password', password: 'test-password' },
        hostKeyPolicy: harness.policy,
      }),
    ).rejects.toBeInstanceOf(ConnectError)

    expect(harness.prompts).toHaveLength(0)
    await expect(harness.knownHosts.find(pattern)).resolves.toMatchObject({ keyBase64: 'WRONG-KEY' })
  })
})
