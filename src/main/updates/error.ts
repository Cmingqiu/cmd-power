import type { UpdateErrorCode } from '../../shared/ipc'

const NETWORK_FAILURE =
  /net::err_|enotfound|econnrefused|econnreset|etimedout|eai_again|err_internet_disconnected|err_name_not_resolved|err_connection|network is unreachable|无法连接更新服务器/i
const NO_RELEASE = /ERR_UPDATER_NO_PUBLISHED_VERSIONS|No published versions on GitHub/i
const RELEASE_INCOMPLETE = /ERR_UPDATER_CHANNEL_FILE_NOT_FOUND|Cannot find .+\.yml in the latest release artifacts/i
const NOT_FOUND = /http error 404|\b404\b|not found/i
const FORBIDDEN = /http error 403|\b403\b|forbidden/i
const RATE_LIMITED = /http error 429|\b429\b|rate limit|too many requests/i

/** 把后端异常归为稳定错误码；中文文案由渲染层决定，原始报文与堆栈不出主进程。 */
export function classifyUpdateError(error: unknown): UpdateErrorCode {
  const message = readMessage(error)
  const code = readField(error, 'code')
  const status = readField(error, 'statusCode') || readField(error, 'status')
  const haystack = `${code} ${status} ${message}`
  if (NETWORK_FAILURE.test(haystack)) return 'E_UPDATE_NETWORK'
  if (NO_RELEASE.test(haystack)) return 'E_UPDATE_NO_RELEASE'
  if (RELEASE_INCOMPLETE.test(haystack)) return 'E_UPDATE_RELEASE_INCOMPLETE'
  if (NOT_FOUND.test(haystack)) return 'E_UPDATE_NOT_FOUND'
  if (FORBIDDEN.test(haystack)) return 'E_UPDATE_FORBIDDEN'
  if (RATE_LIMITED.test(haystack)) return 'E_UPDATE_RATE_LIMITED'
  return 'E_UPDATE_UNKNOWN'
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
