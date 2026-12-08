import { describe, expect, it } from 'vitest'
import { describeFailure, ERROR_TEXT } from '../../src/renderer/src/error-text'

const CODES = [
  'E_UNREACHABLE',
  'E_PORT_REFUSED',
  'E_AUTH_REJECTED',
  'E_KEY_UNREADABLE',
  'E_KEY_PASSPHRASE',
  'E_METHOD_REJECTED',
  'E_HOSTKEY_MISMATCH',
  'E_UNKNOWN',
]

describe('describeFailure', () => {
  it('每个固定错误码都有独立的中文文案', () => {
    const texts = CODES.map((code) => ERROR_TEXT[code])
    expect(texts.every((text) => typeof text === 'string' && text.length > 0)).toBe(true)
    expect(new Set(texts).size).toBe(CODES.length)
  })

  it('带错误码的失败给出中文原因并保留错误码，界面文案不依赖底层异常字符串', () => {
    const text = describeFailure({ code: 'E_AUTH_REJECTED', message: 'All configured authentication methods failed' })
    expect(text).toContain('认证失败')
    expect(text).toContain('E_AUTH_REJECTED')
  })

  it('主机密钥不匹配明确提示中间人风险', () => {
    const text = describeFailure({ code: 'E_HOSTKEY_MISMATCH', message: 'Host key verification failed' })
    expect(text).toContain('中间人')
    expect(text).toContain('E_HOSTKEY_MISMATCH')
    expect(text).not.toContain('Host key verification failed')
  })

  it('未知错误码回落到原始消息，但仍带出错误码', () => {
    const text = describeFailure({ code: 'E_SOMETHING_NEW', message: '意外情况' })
    expect(text).toContain('E_SOMETHING_NEW')
    expect(text).toContain('意外情况')
  })

  it('普通异常直接用消息文本', () => {
    expect(describeFailure(new Error('boom'))).toBe('boom')
    expect(describeFailure('plain')).toBe('plain')
  })
})
