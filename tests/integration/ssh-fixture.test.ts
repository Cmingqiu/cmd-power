import { Client } from 'ssh2'
import { afterEach, describe, expect, it } from 'vitest'
import { createHostKeyPem, startTestSshServer, type TestServer } from '../fixtures/ssh-server'

function connect(port: number, password: string): Promise<Client> {
  return new Promise((resolve, reject) => {
    const client = new Client()
    client.on('ready', () => resolve(client))
    client.on('error', reject)
    client.connect({ host: '127.0.0.1', port, username: 'tester', password })
  })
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

describe('进程内 SSH 夹具', () => {
  let server: TestServer | undefined
  let client: Client | undefined

  afterEach(async () => {
    client?.end()
    client = undefined
    await server?.close()
    server = undefined
  })

  it('能用密码连上并执行命令', async () => {
    server = await startTestSshServer()
    client = await connect(server.port, 'test-password')

    await expect(exec(client, 'uname -a')).resolves.toBe('exec:uname -a\n')
  })

  it('密码错误时认证被拒绝', async () => {
    server = await startTestSshServer()
    await expect(connect(server.port, 'wrong-password')).rejects.toMatchObject({
      level: 'client-authentication',
    })
  })

  it('主机密钥可以替换，用于验证指纹变化', async () => {
    const first = createHostKeyPem()
    const second = createHostKeyPem()
    expect(first).not.toBe(second)

    server = await startTestSshServer({ hostKeyPem: second })
    expect(server.hostKeyPem).toBe(second)
  })
})
