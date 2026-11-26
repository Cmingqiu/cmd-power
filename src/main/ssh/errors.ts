/**
 * 连接失败的错误码。界面文案按错误码查表生成，绝不解析底层异常字符串。
 * 见 specs/ssh-connection-management 的「认证方式」要求。
 */
export const ERROR_CODES = [
  'E_UNREACHABLE',
  'E_PORT_REFUSED',
  'E_AUTH_REJECTED',
  'E_KEY_UNREADABLE',
  'E_KEY_PASSPHRASE',
  'E_METHOD_REJECTED',
  'E_HOSTKEY_MISMATCH',
  'E_UNKNOWN',
] as const

export type ErrorCode = (typeof ERROR_CODES)[number]

type CodedError = {
  code?: string
  level?: string
  message?: string
}

function asCodedError(error: unknown): CodedError {
  if (typeof error !== 'object' || error === null) return { message: String(error) }
  const value = error as Record<string, unknown>
  return {
    code: typeof value['code'] === 'string' ? value['code'] : undefined,
    level: typeof value['level'] === 'string' ? value['level'] : undefined,
    message: typeof value['message'] === 'string' ? value['message'] : undefined,
  }
}

const SOCKET_CODES: Record<string, ErrorCode> = {
  ECONNREFUSED: 'E_PORT_REFUSED',
  ENOTFOUND: 'E_UNREACHABLE',
  EAI_AGAIN: 'E_UNREACHABLE',
  EHOSTUNREACH: 'E_UNREACHABLE',
  ENETUNREACH: 'E_UNREACHABLE',
  ETIMEDOUT: 'E_UNREACHABLE',
  ECONNRESET: 'E_UNREACHABLE',
  EPIPE: 'E_UNREACHABLE',
  ENOENT: 'E_KEY_UNREADABLE',
  EACCES: 'E_KEY_UNREADABLE',
}

/**
 * 把 ssh2 / Node 的底层错误映射为稳定错误码。
 * 判定顺序有讲究：越具体的信号越先匹配，避免被宽泛的认证失败兜走。
 */
export function classifyConnectError(error: unknown): ErrorCode {
  const { code, level, message = '' } = asCodedError(error)

  if (/host verification failed|host key .*does not match|hostdenied/i.test(message)) {
    return 'E_HOSTKEY_MISMATCH'
  }
  if (/encrypted .*private.*key.*no passphrase|passphrase.*required/i.test(message)) {
    return 'E_KEY_PASSPHRASE'
  }
  if (/cannot parse privatekey|invalid .*private ?key|bad private key|unsupported key format/i.test(message)) {
    return 'E_KEY_UNREADABLE'
  }
  if (/all configured authentication methods failed/i.test(message)) {
    return 'E_AUTH_REJECTED'
  }
  if (/no authentication methods? left|unable to authenticate|server denied/i.test(message)) {
    return 'E_METHOD_REJECTED'
  }
  if (level === 'client-authentication') return 'E_AUTH_REJECTED'
  if (code && SOCKET_CODES[code]) return SOCKET_CODES[code]
  return 'E_UNKNOWN'
}
