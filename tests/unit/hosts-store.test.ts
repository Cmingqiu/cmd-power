import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HostsStore, type SecretCipher } from '../../src/main/store/hosts'

/** 测试用可逆替身：真实实现是 Electron safeStorage（DPAPI）。 */
const cipher: SecretCipher = {
  encrypt: (plain) => `cipher:${Buffer.from(plain, 'utf8').toString('base64')}`,
  decrypt: (cipherText) => {
    if (!cipherText.startsWith('cipher:')) throw new Error('bad cipher text')
    return Buffer.from(cipherText.slice('cipher:'.length), 'base64').toString('utf8')
  },
}

const dirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cmdpower-hosts-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('HostsStore', () => {
  it('保存密码时只落密文，列表不外泄凭据', async () => {
    const dir = await tempDir()
    const store = new HostsStore(dir, cipher)

    const summary = await store.add({
      name: '测试机',
      host: '10.0.0.5',
      port: 2222,
      username: 'root',
      auth: { kind: 'password', password: 'super-secret-pw', remember: true },
    })

    expect(summary).toMatchObject({ name: '测试机', port: 2222, hasStoredSecret: true, authKind: 'password' })

    const hostsText = await readFile(join(dir, 'hosts.json'), 'utf8')
    const secretsText = await readFile(join(dir, 'secrets.json'), 'utf8')
    expect(hostsText).not.toContain('super-secret-pw')
    expect(secretsText).not.toContain('super-secret-pw')
    expect(secretsText).toContain('cipher:')
  })

  it('解析出来的密码可以用于连接，且不落回明文文件', async () => {
    const dir = await tempDir()
    const store = new HostsStore(dir, cipher)
    const summary = await store.add({
      name: 'box',
      host: 'box.local',
      username: 'deploy',
      auth: { kind: 'password', password: 'pw-123', remember: true },
    })

    await expect(store.resolveAuth(summary.id)).resolves.toEqual({
      ok: true,
      auth: { kind: 'password', password: 'pw-123' },
    })
  })

  it('不勾选记住时拿不到凭据', async () => {
    const dir = await tempDir()
    const store = new HostsStore(dir, cipher)
    const summary = await store.add({
      name: 'box',
      host: 'box.local',
      username: 'deploy',
      auth: { kind: 'password', password: 'pw-123', remember: false },
    })

    expect(summary.hasStoredSecret).toBe(false)
    await expect(store.resolveAuth(summary.id)).resolves.toEqual({ ok: false, reason: 'missing-secret' })
  })

  it('私钥认证只存路径，连接时再读取文件内容', async () => {
    const dir = await tempDir()
    const keyPath = join(dir, 'id_rsa')
    await writeFile(keyPath, '-----BEGIN RSA PRIVATE KEY-----\nfake\n-----END RSA PRIVATE KEY-----', 'utf8')

    const store = new HostsStore(dir, cipher)
    const summary = await store.add({
      name: 'keybox',
      host: 'keybox.local',
      username: 'deploy',
      auth: { kind: 'privateKey', privateKeyPath: keyPath, passphrase: 'pp', remember: true },
    })

    expect(summary.authKind).toBe('privateKey')
    const lookup = await store.resolveAuth(summary.id)
    expect(lookup.ok).toBe(true)
    if (lookup.ok && lookup.auth.kind === 'privateKey') {
      expect(lookup.auth.privateKey).toContain('BEGIN RSA PRIVATE KEY')
      expect(lookup.auth.passphrase).toBe('pp')
    }
  })

  it('删除主机时一并删除其凭据', async () => {
    const dir = await tempDir()
    const store = new HostsStore(dir, cipher)
    const summary = await store.add({
      name: 'box',
      host: 'box.local',
      username: 'deploy',
      auth: { kind: 'password', password: 'pw', remember: true },
    })

    await expect(store.remove(summary.id)).resolves.toBe(true)
    await expect(store.remove(summary.id)).resolves.toBe(false)

    const secrets = JSON.parse(await readFile(join(dir, 'secrets.json'), 'utf8')) as { secrets: Record<string, string> }
    expect(Object.keys(secrets.secrets)).toHaveLength(0)
    await expect(store.list()).resolves.toEqual([])
  })

  it('未知主机返回 unknown-host', async () => {
    const dir = await tempDir()
    const store = new HostsStore(dir, cipher)
    await expect(store.resolveAuth('nope')).resolves.toEqual({ ok: false, reason: 'unknown-host' })
  })

  it('hosts.json 损坏时备份并从空清单恢复', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'hosts.json'), '{ not json', 'utf8')

    const store = new HostsStore(dir, cipher)
    await expect(store.list()).resolves.toEqual([])
    await expect(readFile(join(dir, 'hosts.json.corrupt'), 'utf8')).resolves.toBe('{ not json')
  })
})
