import { Client, utils } from 'ssh2'
import { classifyConnectError, type ErrorCode } from './errors'
import { evaluateHostKey, fingerprintSha256, hostPattern, type KnownHostsFile } from './known-hosts'

export type SshAuth =
  | { kind: 'password'; password: string }
  | { kind: 'privateKey'; privateKey: string; passphrase?: string }
  | { kind: 'keyboardInteractive'; password: string }

export type HostKeyPrompt = {
  pattern: string
  keyType: string
  fingerprint: string
}

export type HostKeyPolicy = {
  /** 未知主机时询问用户是否信任，返回 true 表示接受并写入 known_hosts。 */
  confirmUnknownHost: (prompt: HostKeyPrompt) => Promise<boolean>
  knownHosts: KnownHostsFile
}

export type KeyboardInteractivePrompt = {
  name: string
  instructions: string
  prompts: readonly { prompt: string; echo: boolean }[]
}

export type ConnectRequest = {
  host: string
  port?: number
  username: string
  auth: SshAuth
  hostKeyPolicy: HostKeyPolicy
  /** 交互式认证的应答来源；返回的数组长度必须与 prompts 一致。 */
  answerKeyboardInteractive?: (request: KeyboardInteractivePrompt) => Promise<string[]>
  readyTimeoutMs?: number
}

export type ConnectFailure = {
  code: ErrorCode
  message: string
}

export class ConnectError extends Error {
  readonly code: ErrorCode

  constructor(failure: ConnectFailure) {
    super(failure.message)
    this.name = 'ConnectError'
    this.code = failure.code
  }
}

export class SshConnection {
  constructor(readonly client: Client) {}

  end(): void {
    this.client.end()
  }
}

/**
 * 建立一条 SSH 连接。
 * 主机密钥校验在同一条连接内通过异步 hostVerifier 完成，不做「先探测再连接」。
 */
export async function connectHost(request: ConnectRequest): Promise<SshConnection> {
  const port = request.port ?? 22
  const pattern = hostPattern(request.host, port)
  const knownHosts = request.hostKeyPolicy.knownHosts
  await knownHosts.load()

  const client = new Client()
  let hostKeyRejected = false
  let settled = false

  return await new Promise<SshConnection>((resolve, reject) => {
    const fail = (error: unknown): void => {
      if (settled) return
      settled = true
      const code = hostKeyRejected ? 'E_HOSTKEY_MISMATCH' : classifyConnectError(error)
      const message = error instanceof Error ? error.message : String(error)
      reject(new ConnectError({ code, message }))
    }

    client.on('ready', () => {
      if (settled) return
      settled = true
      resolve(new SshConnection(client))
    })

    client.on('error', (error) => {
      if (process.env['CMDPOWER_DEBUG']) {
        console.log('[connect] client error', error?.message)
      }
      fail(error)
    })
    client.on('close', () => {
      if (process.env['CMDPOWER_DEBUG']) {
        console.log('[connect] client close')
      }
    })

    if (request.auth.kind === 'keyboardInteractive') {
      client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
        const answer = request.answerKeyboardInteractive
        if (!answer) {
          client.end()
          fail(new Error('服务器要求交互式认证，但没有提供应答来源'))
          return
        }
        void answer({
          name: _name,
          instructions: _instructions,
          // 只有服务器显式要求关闭回显时才遮罩；未声明视为可回显。
          prompts: prompts.map((prompt) => ({ prompt: prompt.prompt, echo: prompt.echo !== false })),
        })
          .then((answers) => finish(answers))
          .catch(() => {
            client.end()
            fail(new Error('交互式认证被取消'))
          })
      })
    }

    client.connect({
      host: request.host,
      port,
      username: request.username,
      readyTimeout: request.readyTimeoutMs ?? 15_000,
      tryKeyboard: request.auth.kind === 'keyboardInteractive',
      password: request.auth.kind === 'password' ? request.auth.password : undefined,
      privateKey: request.auth.kind === 'privateKey' ? request.auth.privateKey : undefined,
      passphrase: request.auth.kind === 'privateKey' ? request.auth.passphrase : undefined,
      hostVerifier: (key: Buffer, verify: (valid: boolean) => void) => {
        void (async () => {
          const parsed = utils.parseKey(key)
          const keyType = parsed && !(parsed instanceof Error) ? parsed.type : 'unknown'
          const keyBase64 = Buffer.from(key).toString('base64')
          const status = evaluateHostKey(await knownHosts.list(), pattern, keyType, keyBase64)

          if (status === 'known-match') {
            verify(true)
            return
          }
          if (status === 'known-mismatch') {
            hostKeyRejected = true
            verify(false)
            return
          }

          const accepted = await request.hostKeyPolicy.confirmUnknownHost({
            pattern,
            keyType,
            fingerprint: fingerprintSha256(keyBase64),
          })
          if (!accepted) {
            hostKeyRejected = true
            verify(false)
            return
          }
          await knownHosts.upsert({ host: pattern, keyType, keyBase64 })
          verify(true)
        })().catch(() => {
          hostKeyRejected = true
          verify(false)
        })
      },
    })
  })
}
