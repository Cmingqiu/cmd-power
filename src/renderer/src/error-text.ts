import type { UpdateErrorCode } from '../../shared/ipc'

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
  E_DOCUMENT_UNSUPPORTED: '暂不支持预览此文件：仅支持 UTF-8 文本和常见光栅图片',
  E_DOCUMENT_TOO_LARGE: '文件过大：文本最多 1 MiB，图片最多 10 MiB',
  E_DOCUMENT_NOT_REGULAR: '只能打开普通文件',
  E_DOCUMENT_NOT_TEXT: '文本不能包含空字符',
  E_DOCUMENT_NO_SESSION: '会话已断开，无法访问文件',
  E_LOCALFS_PATH: '文件路径无效或文件操作失败',
  E_LOCALFS_MISSING: '文件或目录不存在',
  E_LOCALFS_TYPE: '目标是错误的文件类型',
  E_LOCALFS_DENIED: '没有访问权限',
  E_LOCALFS_EXISTS: '同名文件或目录已存在',
  E_SFTP_NOT_FOUND: '远端文件或目录不存在',
  E_SFTP_PERMISSION: '远端权限不足',
  E_SFTP_FAILURE: '远端文件操作失败',
  E_SFTP_UNSUPPORTED: '远端服务器不支持该文件操作',
  E_SFTP_EOF: '远端文件读取中断',
  E_SFTP_CANCELLED: '传输已取消',
  E_SFTP_UNKNOWN: '远端文件操作失败：连接可能已断开或出现未知异常',
  E_UPLOAD_LOCAL: '读取本地文件失败',
  E_UPLOAD_TYPE_CONFLICT: '目标已有类型不同的同名项，无法覆盖',
  E_UNKNOWN: '连接失败：未知原因',
  E_UPDATE_NETWORK: '无法连接更新服务器，请检查网络后重试',
  E_UPDATE_NOT_FOUND: '更新源未找到（404）',
  E_UPDATE_FORBIDDEN: '更新源拒绝访问（403）',
  E_UPDATE_RATE_LIMITED: '请求过于频繁，请稍后重试',
  E_UPDATE_NO_RELEASE: '尚未发布可用版本，请稍后重试',
  E_UPDATE_RELEASE_INCOMPLETE: '更新源发布不完整，请稍后重试',
  E_UPDATE_UNKNOWN: '更新服务异常，请稍后重试',
}

/** 更新失败文案只由错误码决定；未知码同样回落到固定文案，不透出来自更新源或异常的文本。 */
export function updateErrorText(code: UpdateErrorCode): string {
  return ERROR_TEXT[code] ?? ERROR_TEXT.E_UPDATE_UNKNOWN ?? '更新服务异常，请稍后重试'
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
