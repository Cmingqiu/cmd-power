import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Client } from 'ssh2'
import { afterEach, describe, expect, it } from 'vitest'
import { HostCatalog } from '../../src/main/hosts/catalog'
import type { EffectiveHost } from '../../src/main/hosts/ssh-config'
import { connectHost } from '../../src/main/ssh/connect'
import { HostsStore } from '../../src/main/store/hosts'
import { createClientKeyPair, startTestSshServer, type TestServer } from '../fixtures/ssh-server'
import { createHostHarness, disposeHostHarness, type HostHarness } from '../helpers/host-harness'

const servers: TestServer[] = []
const harnesses: HostHarness[] = []
const dirs: string[] = []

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

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
  await Promise.all(harnesses.splice(0).map((harness) => disposeHostHarness(harness)))
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('从 ~/.ssh/config 导入的主机可以直接连上', () => {
  it('用 IdentityFile 指定的私钥完成连接', async () => {
    const { privateKeyPem } = createClientKeyPair()
    const server = await startTestSshServer({ clientKeyPem: privateKeyPem })
    servers.push(server)

    const dir = await mkdtemp(join(tmpdir(), 'cmdpower-catalog-connect-'))
    dirs.push(dir)
    const keyPath = join(dir, 'id_rsa')
    await writeFile(keyPath, privateKeyPem, 'utf8')

    const configHost: EffectiveHost = {
      alias: 'testbox',
      hostName: '127.0.0.1',
      port: server.port,
      user: 'tester',
      identityFiles: [keyPath],
      hostKeyAlias: undefined,
      sourceFile: join(dir, 'config'),
    }

    const catalog = new HostCatalog({
      hosts: new HostsStore(dir, {
        encrypt: (plain) => plain,
        decrypt: (cipherText) => cipherText,
      }),
      aliasesFile: join(dir, 'aliases.json'),
      loadConfigEntries: async () => [configHost],
      readKeyFile: async (path) => {
        try {
          return await (await import('node:fs/promises')).readFile(path, 'utf8')
        } catch {
          return undefined
        }
      },
    })

    const resolved = await catalog.resolve('ssh-config:testbox')
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return

    const harness = await createHostHarness()
    harnesses.push(harness)

    const connection = await connectHost({
      host: resolved.target.host,
      port: resolved.target.port,
      username: resolved.target.username,
      auth: resolved.auth,
      hostKeyPolicy: harness.policy,
    })

    await expect(exec(connection.client, 'uname')).resolves.toBe('exec:uname\n')
    connection.end()
  })
})
