import { describe, expect, it } from 'vitest'
import { classifyUpdateError } from '../../src/main/updates/error'
import { updateErrorText } from '../../src/renderer/src/error-text'

describe('更新错误码契约', () => {
  it('主进程只按稳定错误码分类，不把原始异常文本带回共享状态', () => {
    expect(
      classifyUpdateError(Object.assign(new Error('net::ERR_INTERNET_DISCONNECTED'), { code: 'ENOTFOUND' })),
    ).toBe('E_UPDATE_NETWORK')
    expect(classifyUpdateError(new Error('模拟更新检查失败：无法连接更新服务器'))).toBe('E_UPDATE_NETWORK')
    expect(classifyUpdateError(Object.assign(new Error('request failed'), { statusCode: 404 }))).toBe(
      'E_UPDATE_NOT_FOUND',
    )
    expect(classifyUpdateError(Object.assign(new Error('http error'), { status: 403 }))).toBe(
      'E_UPDATE_FORBIDDEN',
    )
    expect(classifyUpdateError(new Error('HTTP error 429 Too Many Requests'))).toBe('E_UPDATE_RATE_LIMITED')
    expect(classifyUpdateError(new Error('secret-stack-frame\nat C:\\private'))).toBe('E_UPDATE_UNKNOWN')
  })

  it('渲染层把每个错误码映射成固定的中文文案，未知码也不透出外部文本', () => {
    expect(updateErrorText('E_UPDATE_NETWORK')).toBe('无法连接更新服务器，请检查网络后重试')
    expect(updateErrorText('E_UPDATE_NOT_FOUND')).toBe('更新源未找到（404）')
    expect(updateErrorText('E_UPDATE_FORBIDDEN')).toBe('更新源拒绝访问（403）')
    expect(updateErrorText('E_UPDATE_RATE_LIMITED')).toBe('请求过于频繁，请稍后重试')
    expect(updateErrorText('E_UPDATE_NO_RELEASE')).toBe('尚未发布可用版本，请稍后重试')
    expect(updateErrorText('E_UPDATE_RELEASE_INCOMPLETE')).toBe('更新源发布不完整，请稍后重试')
    expect(updateErrorText('E_UPDATE_UNKNOWN')).toBe('更新服务异常，请稍后重试')
  })

  it('Chromium/Electron 网络栈错误即使不是 ERR_CONNECTION_* 也归为网络失败', () => {
    for (const message of [
      'net::ERR_TIMED_OUT',
      'net::ERR_EMPTY_RESPONSE',
      'net::ERR_HTTP2_PROTOCOL_ERROR',
      'net::ERR_PROXY_CONNECTION_FAILED',
      'net::ERR_TUNNEL_CONNECTION_FAILED',
      'net::ERR_SSL_PROTOCOL_ERROR',
    ]) {
      expect(classifyUpdateError(new Error(message))).toBe('E_UPDATE_NETWORK')
    }
  })

  it('electron-updater 的发布源错误码不被误报成更新服务异常', () => {
    expect(
      classifyUpdateError(
        Object.assign(new Error('No published versions on GitHub'), { code: 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' }),
      ),
    ).toBe('E_UPDATE_NO_RELEASE')
    expect(
      classifyUpdateError(
        Object.assign(
          new Error(
            'Cannot find latest.yml in the latest release artifacts (https://github.com/Cmingqiu/cmd-power/releases/download/v0.1.0/latest.yml): HttpError: 404 Not Found',
          ),
          { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' },
        ),
      ),
    ).toBe('E_UPDATE_RELEASE_INCOMPLETE')
    expect(
      classifyUpdateError(
        Object.assign(
          new Error(
            'Unable to find latest version on GitHub (https://github.com/Cmingqiu/cmd-power/releases/latest), please ensure a production release exists: HttpError: 404 Not Found',
          ),
          { code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND' },
        ),
      ),
    ).toBe('E_UPDATE_NOT_FOUND')
  })
})
