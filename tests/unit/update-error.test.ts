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
    expect(updateErrorText('E_UPDATE_UNKNOWN')).toBe('更新服务异常，请稍后重试')
  })
})
