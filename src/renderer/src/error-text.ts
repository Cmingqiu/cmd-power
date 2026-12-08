/** 错误码 → 界面文案：用户看到的解释只由错误码决定，底层异常字符串仅作未知码的兜底。 */
export const ERROR_TEXT: Record<string, string> = {
  E_UNREACHABLE: '无法连接到主机：网络不可达或地址错误',
  E_PORT_REFUSED: '端口被拒绝：目标端口没有 SSH 服务',
  E_AUTH_REJECTED: '认证失败：用户名、密码或私钥不被接受',
  E_KEY_UNREADABLE: '私钥不可读：请检查私钥路径与文件权限',
  E_KEY_PASSPHRASE: '私钥口令错误',
  E_METHOD_REJECTED: '服务器拒绝了这个认证方式',
  E_HOSTKEY_MISMATCH: '服务器公钥与已记录的不一致，已阻断连接（存在中间人风险）',
  E_LOCAL_SHELL: '本地终端启动失败：请检查设置里的 shell 路径是否存在',
  E_UNKNOWN: '连接失败：未知原因',
}

export function describeFailure(error: unknown): string {
  const message = readMessage(error)
  const code = readCode(error)
  if (!code) return message
  const known = ERROR_TEXT[code]
  return known ? `${known} · ${code}` : `${message} · ${code}`
}

function readMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string') return message
  }
  return String(error)
}

function readCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' && code.startsWith('E_') ? code : undefined
}
