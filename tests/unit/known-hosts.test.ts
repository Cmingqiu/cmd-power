import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  evaluateHostKey,
  fingerprintSha256,
  hostPattern,
  KnownHostsFile,
  parseKnownHosts,
  serializeKnownHosts,
} from '../../src/main/ssh/known-hosts'

const tempDirs: string[] = []

async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cmdpower-kh-'))
  tempDirs.push(dir)
  return join(dir, 'known_hosts')
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('hostPattern', () => {
  it('22 端口用裸主机名，其他端口用 [host]:port', () => {
    expect(hostPattern('example.com', 22)).toBe('example.com')
    expect(hostPattern('example.com', 2222)).toBe('[example.com]:2222')
    expect(hostPattern('127.0.0.1', 22)).toBe('127.0.0.1')
  })
})

describe('fingerprintSha256', () => {
  it('输出 OpenSSH 风格指纹且去掉补位等号', () => {
    const key = Buffer.from('some-public-key-blob').toString('base64')
    const fingerprint = fingerprintSha256(key)
    expect(fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]+$/)
    expect(fingerprint).not.toContain('=')
  })

  it('同一密钥稳定，不同密钥不同', () => {
    const a = fingerprintSha256(Buffer.from('a').toString('base64'))
    const b = fingerprintSha256(Buffer.from('b').toString('base64'))
    expect(fingerprintSha256(Buffer.from('a').toString('base64'))).toBe(a)
    expect(a).not.toBe(b)
  })
})

describe('known_hosts 解析与序列化', () => {
  it('跳过注释与空行，坏行不会让整份文件失效', () => {
    const text = [
      '# comment',
      '',
      'example.com ssh-ed25519 AAAABBBB',
      '[example.com]:2222 ssh-rsa AAAACCCC',
      'broken-line',
    ].join('\n')

    expect(parseKnownHosts(text)).toEqual([
      { host: 'example.com', keyType: 'ssh-ed25519', keyBase64: 'AAAABBBB' },
      { host: '[example.com]:2222', keyType: 'ssh-rsa', keyBase64: 'AAAACCCC' },
    ])
  })

  it('序列化后可原样解析回来', () => {
    const entries = [{ host: 'example.com', keyType: 'ssh-ed25519', keyBase64: 'AAAA' }]
    expect(parseKnownHosts(serializeKnownHosts(entries))).toEqual(entries)
  })
})

describe('evaluateHostKey', () => {
  const pattern = '[127.0.0.1]:2222'
  const entries = [{ host: pattern, keyType: 'ssh-rsa', keyBase64: 'KNOWN' }]

  it('没有记录时返回 unknown', () => {
    expect(evaluateHostKey([], pattern, 'ssh-rsa', 'KNOWN')).toBe('unknown')
  })

  it('算法与公钥都一致时返回 known-match', () => {
    expect(evaluateHostKey(entries, pattern, 'ssh-rsa', 'KNOWN')).toBe('known-match')
  })

  it('公钥一致但算法不同也算不匹配', () => {
    expect(evaluateHostKey(entries, pattern, 'ssh-ed25519', 'KNOWN')).toBe('known-mismatch')
  })

  it('公钥不同返回 known-mismatch', () => {
    expect(evaluateHostKey(entries, pattern, 'ssh-rsa', 'OTHER')).toBe('known-mismatch')
  })
})

describe('KnownHostsFile', () => {
  it('首次读取不存在的文件得到空列表', async () => {
    const store = new KnownHostsFile(await tempFile())
    await expect(store.list()).resolves.toEqual([])
  })

  it('upsert 写入 OpenSSH 明文格式，重复主机只保留最新一条', async () => {
    const filePath = await tempFile()
    const store = new KnownHostsFile(filePath)

    await store.upsert({ host: 'example.com', keyType: 'ssh-ed25519', keyBase64: 'AAAA' })
    await store.upsert({ host: 'example.com', keyType: 'ssh-ed25519', keyBase64: 'BBBB' })

    expect(await store.list()).toEqual([{ host: 'example.com', keyType: 'ssh-ed25519', keyBase64: 'BBBB' }])
    await expect(readFile(filePath, 'utf8')).resolves.toBe('example.com ssh-ed25519 BBBB')
  })

  it('remove 删除后返回 true，删除不存在的记录返回 false', async () => {
    const store = new KnownHostsFile(await tempFile())
    await store.upsert({ host: 'example.com', keyType: 'ssh-ed25519', keyBase64: 'AAAA' })

    await expect(store.remove('example.com')).resolves.toBe(true)
    await expect(store.remove('example.com')).resolves.toBe(false)
    await expect(store.list()).resolves.toEqual([])
  })

  it('重新打开文件能读回已保存的记录', async () => {
    const filePath = await tempFile()
    await new KnownHostsFile(filePath).upsert({ host: 'example.com', keyType: 'ssh-rsa', keyBase64: 'AAAA' })

    const reopened = new KnownHostsFile(filePath)
    expect(await reopened.find('example.com')).toEqual({
      host: 'example.com',
      keyType: 'ssh-rsa',
      keyBase64: 'AAAA',
    })
  })
})
