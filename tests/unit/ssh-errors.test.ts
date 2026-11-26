import { describe, expect, it } from 'vitest'
import { classifyConnectError, ERROR_CODES } from '../../src/main/ssh/errors'

describe('classifyConnectError', () => {
  it('把 DNS 与网络不可达映射为 E_UNREACHABLE', () => {
    expect(classifyConnectError({ code: 'ENOTFOUND' })).toBe('E_UNREACHABLE')
    expect(classifyConnectError({ code: 'EHOSTUNREACH' })).toBe('E_UNREACHABLE')
    expect(classifyConnectError({ code: 'ETIMEDOUT' })).toBe('E_UNREACHABLE')
  })

  it('把端口拒绝映射为 E_PORT_REFUSED', () => {
    expect(classifyConnectError({ code: 'ECONNREFUSED' })).toBe('E_PORT_REFUSED')
  })

  it('把认证失败映射为 E_AUTH_REJECTED', () => {
    expect(
      classifyConnectError({ level: 'client-authentication', message: 'All configured authentication methods failed' }),
    ).toBe('E_AUTH_REJECTED')
    expect(classifyConnectError({ level: 'client-authentication', message: 'something else' })).toBe('E_AUTH_REJECTED')
  })

  it('把服务器拒绝认证方式映射为 E_METHOD_REJECTED', () => {
    expect(classifyConnectError({ message: 'No authentication methods left to try!' })).toBe('E_METHOD_REJECTED')
  })

  it('区分私钥不可读与缺少口令', () => {
    expect(classifyConnectError({ message: 'Cannot parse privateKey: Unsupported key format' })).toBe('E_KEY_UNREADABLE')
    expect(classifyConnectError({ code: 'ENOENT', message: 'no such file' })).toBe('E_KEY_UNREADABLE')
    expect(
      classifyConnectError({ message: 'Encrypted private OpenSSH key detected, but no passphrase given' }),
    ).toBe('E_KEY_PASSPHRASE')
  })

  it('把主机密钥不匹配映射为 E_HOSTKEY_MISMATCH', () => {
    expect(classifyConnectError(new Error('Host verification failed'))).toBe('E_HOSTKEY_MISMATCH')
  })

  it('未知错误落到 E_UNKNOWN，而不是伪装成网络问题', () => {
    expect(classifyConnectError(new Error('boom'))).toBe('E_UNKNOWN')
    expect(classifyConnectError(undefined)).toBe('E_UNKNOWN')
  })

  it('所有返回值都在错误码集合内', () => {
    const samples: unknown[] = [
      { code: 'ECONNREFUSED' },
      { code: 'ENOTFOUND' },
      { level: 'client-authentication' },
      { message: 'No authentication methods left to try!' },
      { message: 'Cannot parse privateKey' },
      { message: 'Encrypted private OpenSSH key detected, but no passphrase given' },
      new Error('Host verification failed'),
      new Error('unknown'),
      42,
      null,
    ]
    for (const sample of samples) {
      expect(ERROR_CODES).toContain(classifyConnectError(sample))
    }
  })
})
