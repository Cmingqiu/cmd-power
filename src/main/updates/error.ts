const NETWORK_FAILURE =
  /enotfound|econnrefused|econnreset|etimedout|eai_again|err_internet_disconnected|err_name_not_resolved|err_connection|network is unreachable|无法连接更新服务器/i
const NOT_FOUND = /http error 404|\b404\b|not found/i
const FORBIDDEN = /http error 403|\b403\b|forbidden/i
const RATE_LIMITED = /http error 429|\b429\b|rate limit|too many requests/i

/** 把后端异常收成一句中文原因；只取首行，不把堆栈或长报文直接给用户。 */
export function readableUpdateError(error: unknown): string {
  const message = readMessage(error)
  const code = readField(error, 'code')
  const status = readField(error, 'statusCode') ?? readField(error, 'status')
  const haystack = `${code} ${status} ${message}`
  if (NETWORK_FAILURE.test(haystack)) return '无法连接更新服务器，请检查网络后重试'
  if (NOT_FOUND.test(haystack)) return '更新源未找到（404）'
  if (FORBIDDEN.test(haystack)) return '更新源拒绝访问（403）'
  if (RATE_LIMITED.test(haystack)) return '请求过于频繁，请稍后重试'

  const line = message
    .split(/\r?\n/, 1)[0]
    ?.replace(/^error:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!line) return '未知错误，请稍后重试'
  const clipped = line.length > 160 ? `${line.slice(0, 160)}…` : line
  return `更新服务异常：${clipped}`
}

function readMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return readField(error, 'message')
}

function readField(error: unknown, key: string): string {
  if (typeof error !== 'object' || error === null) return ''
  const value = (error as Record<string, unknown>)[key]
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}
