import { generateKeyPairSync } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { Server, utils } from 'ssh2'
import { attachSftpServer, type VirtualFs } from './virtual-fs'

export type TestServerOptions = {
  username?: string
  password?: string
  /** 覆盖默认主机密钥，用于验证「指纹变化」这类场景。 */
  hostKeyPem?: string
  /** 允许的客户端私钥（PEM）。ssh2 无法解析 RSA 公钥 PEM，因此由私钥推导公钥。 */
  clientKeyPem?: string
  /** 固定端口，便于在同一 host:port 上验证指纹变化。 */
  port?: number
  /** 提供后启用 SFTP 子系统，读写这个内存文件系统。 */
  sftp?: VirtualFs
  /** 覆盖 exec 通道的应答；不给时沿用固定的 `exec:<command>` 回显。 */
  exec?: (command: string) => TestExecResult | Promise<TestExecResult>
}

export type TestExecResult = {
  stdout?: string
  code?: number
  /** 不写任何输出也不结束通道，用来验证客户端的超时与关闭语义。 */
  hang?: boolean
}

export type TestServerStats = {
  connectionsOpened: number
  connectionsClosed: number
  shells: number
  ptySizes: { cols: number; rows: number }[]
  windowChanges: { cols: number; rows: number }[]
  /** 远端 shell 收到的中断字节（Ctrl+C，\x03）次数。 */
  interrupts: number
}

export type TestServer = {
  port: number
  hostKeyPem: string
  stats: () => TestServerStats
  /** 模拟连接层故障：直接把所有连接断掉。 */
  dropConnections: () => void
  close: () => Promise<void>
}

/**
 * 生成一把 RSA 主机密钥（PEM）。ssh2 的 Server 与 Client 都能直接吃 PEM，
 * 不需要外部 ssh-keygen，CI 上也能跑。
 */
export function createHostKeyPem(): string {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
  })
  return privateKey
}

/** 生成一对客户端密钥；返回私钥 PEM 与可在服务端比对的公钥信息。 */
export function createClientKeyPair(): { privateKeyPem: string; publicKeyBlob: Buffer; publicKeyType: string } {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
  })
  const parsed = utils.parseKey(privateKey)
  if (parsed instanceof Error) throw parsed
  return { privateKeyPem: privateKey, publicKeyBlob: parsed.getPublicSSH(), publicKeyType: parsed.type }
}

/**
 * 服务端拿到的签名不含算法前缀，且 rsa-sha2-* 与 ssh-rsa 用不同 hash。
 * 夹具里按候选 hash 依次尝试即可，不必复制 ssh2 内部协商细节。
 */
function verifySignature(key: { verify: (data: Buffer, signature: Buffer, algo?: string) => boolean }, blob: Buffer, signature: Buffer, hashAlgo?: string): boolean {
  const candidates = [hashAlgo, 'sha256', 'sha512', 'sha1'].filter((algo): algo is string => Boolean(algo))
  return candidates.some((algo) => key.verify(blob, signature, algo) === true)
}

/**
 * 进程内 SSH 服务器，覆盖认证、exec 与 shell 通道。用于协议级测试，
 * 不依赖 Docker 或系统 sshd。sftp 子系统不在夹具范围内（需要真实目标）。
 */
export async function startTestSshServer(options: TestServerOptions = {}): Promise<TestServer> {
  const username = options.username ?? 'tester'
  const password = options.password ?? 'test-password'
  const hostKeyPem = options.hostKeyPem ?? createHostKeyPem()
  const allowedClientKey = options.clientKeyPem ? utils.parseKey(options.clientKeyPem) : undefined
  const allowedPublic =
    allowedClientKey && !(allowedClientKey instanceof Error)
      ? { type: allowedClientKey.type, blob: allowedClientKey.getPublicSSH() }
      : undefined

  const clients = new Set<{ end: () => void }>()
  const stats: TestServerStats = {
    connectionsOpened: 0,
    connectionsClosed: 0,
    shells: 0,
    ptySizes: [],
    windowChanges: [],
    interrupts: 0,
  }

  const server = new Server({ hostKeys: [hostKeyPem] }, (client) => {
    client.on('error', (error) => {
      // 客户端拒掉主机密钥或中途断开时，服务端会收到 KEX 失败；夹具里无需上报。
      if (process.env['CMDPOWER_DEBUG']) {
        console.log('[fixture] client error', error.message)
      }
    })

    client.on('close', () => {
      if (process.env['CMDPOWER_DEBUG']) {
        console.log('[fixture] client close')
      }
    })

    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === username && ctx.password === password) {
        ctx.accept()
        return
      }

      if (ctx.method === 'keyboard-interactive') {
        ctx.prompt([{ prompt: 'Password: ', echo: false }], (answers) => {
          if (answers[0] === password) ctx.accept()
          else ctx.reject()
        })
        return
      }

      if (ctx.method === 'publickey' && allowedPublic && allowedClientKey && !(allowedClientKey instanceof Error)) {
        if (ctx.key.algo !== allowedPublic.type || !ctx.key.data.equals(allowedPublic.blob)) {
          ctx.reject()
          return
        }
        if (!ctx.signature) {
          // 客户端先探测公钥是否可接受，此时不做签名校验。
          ctx.accept()
          return
        }
        const blob = (ctx as unknown as { blob?: Buffer }).blob
        if (blob && verifySignature(allowedClientKey, blob, ctx.signature, ctx.hashAlgo)) {
          ctx.accept()
          return
        }
        ctx.reject()
        return
      }

      ctx.reject(['password', 'keyboard-interactive', 'publickey'])
    })

    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept()

        if (options.sftp) attachSftpServer(session as never, options.sftp)

        session.on('exec', (acceptExec, _reject, info) => {
          const stream = acceptExec()
          const command = info.command
          if (!options.exec) {
            stream.write(`exec:${command}\n`)
            stream.exit(0)
            stream.end()
            return
          }
          // 应答异步给出：夹具要能模拟「命令迟迟不返回」，这种场景下通道只能等客户端关。
          void Promise.resolve()
            .then(() => options.exec?.(command))
            .then((result) => {
              if (!result || result.hang) return
              if (result.stdout) stream.write(result.stdout)
              stream.exit(result.code ?? 0)
              stream.end()
            })
            .catch(() => {
              stream.exit(1)
              stream.end()
            })
        })

        session.on('pty', (acceptPty, _rejectPty, info) => {
          stats.ptySizes.push({ cols: info.cols, rows: info.rows })
          acceptPty()
        })

        // window-change 在实际运行时给的参数与类型声明不完全一致（accept 可能不存在），
        // 这里按「取最后一个对象当 info、取第一个函数当 accept」的方式兼容。
        session.on('window-change', (...args: unknown[]) => {
          const info = (args[2] ?? args[1] ?? args[0]) as { cols?: number; rows?: number } | undefined
          stats.windowChanges.push({ cols: info?.cols ?? 0, rows: info?.rows ?? 0 })
          const accept = args.find((arg) => typeof arg === 'function')
          if (accept) (accept as () => void)()
        })

        session.on('shell', (acceptShell) => {
          stats.shells += 1
          const stream = acceptShell()
          let line = ''
          let echoOn = true
          const prompt = (): void => {
            stream.write('\r\n$ ')
          }
          stream.write('$ ')
          stream.on('data', (data: Buffer) => {
            const text = data.toString('utf8')
            if (text.includes('\x03')) stats.interrupts += 1
            // 测试钩子：让远端「上报」当前目录，用来验证 OSC 7 跟随链路。
            if (text.startsWith('pwd-report:')) {
              stream.write(`\u001b]7;file://fixture${text.slice('pwd-report:'.length).trim()}\u0007`)
              prompt()
              return
            }
            // 普通输入（没有回车/退格）一次回显完，和真实 PTY 的批量回显一致。
            if (!/[\r\n\x7f]/.test(text)) {
              line += text
              if (echoOn) stream.write(text)
              return
            }
            for (const char of text) {
              if (char === '\r' || char === '\n') {
                // stty 钩子用来模拟「回显关闭」：提示层此时必须停止提示且不记录历史。
                if (line.trim() === 'stty -echo') echoOn = false
                else if (line.trim() === 'stty echo') echoOn = true
                line = ''
                prompt()
                continue
              }
              if (char === '\x7f') {
                line = line.slice(0, -1)
                // 真实 shell 用「退格 空格 退格」让屏幕擦掉一个字符，不把 DEL 原样回显。
                stream.write('\b \b')
                continue
              }
              line += char
              if (echoOn) stream.write(char)
            }
          })
        })
      })
    })
  })

  server.on('connection', (client) => {
    stats.connectionsOpened += 1
    clients.add(client)
    client.on('close', () => {
      clients.delete(client)
      stats.connectionsClosed += 1
    })
  })

  await new Promise<void>((resolve) => {
    server.listen(options.port ?? 0, '127.0.0.1', resolve)
  })

  const { port } = server.address() as AddressInfo

  return {
    port,
    hostKeyPem,
    stats: () => structuredClone(stats),
    dropConnections: () => {
      for (const client of [...clients]) client.end()
      clients.clear()
    },
    close: async () => {
      for (const client of clients) client.end()
      clients.clear()
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
    },
  }
}
