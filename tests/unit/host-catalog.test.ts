import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HostCatalog } from '../../src/main/hosts/catalog'
import type { EffectiveHost } from '../../src/main/hosts/ssh-config'
import { HostsStore, type SecretCipher } from '../../src/main/store/hosts'

const cipher: SecretCipher = {
  encrypt: (plain) => `cipher:${Buffer.from(plain, 'utf8').toString('base64')}`,
  decrypt: (cipherText) => Buffer.from(cipherText.slice('cipher:'.length), 'base64').toString('utf8'),
}

const dirs: string[] = []

async function setup(options: {
  configEntries?: EffectiveHost[]
  files?: Record<string, string>
  defaultUsername?: () => string
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'cmdpower-catalog-'))
  dirs.push(dir)
  const hosts = new HostsStore(dir, cipher)
  const catalog = new HostCatalog({
    hosts,
    aliasesFile: join(dir, 'config-aliases.json'),
    loadConfigEntries: async () => options.configEntries ?? [],
    readKeyFile: async (path) => options.files?.[path],
    defaultUsername: options.defaultUsername ?? (() => 'localuser'),
  })
  return { dir, hosts, catalog }
}

function configHost(overrides: Partial<EffectiveHost> = {}): EffectiveHost {
  return {
    alias: 'web1',
    hostName: '10.0.0.11',
    port: 2222,
    user: 'deploy',
    identityFiles: [],
    hostKeyAlias: undefined,
    sourceFile: '/home/u/.ssh/config',
    ...overrides,
  }
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('HostCatalog', () => {
  it('同时列出应用内主机与导入主机，并标注来源', async () => {
    const { hosts, catalog } = await setup({ configEntries: [configHost()] })
    await hosts.add({
      name: 'manual',
      host: '1.1.1.1',
      username: 'root',
      auth: { kind: 'password', password: 'pw', remember: false },
    })

    const list = await catalog.list()
    expect(list.map((host) => [host.name, host.source])).toEqual([
      ['manual', 'manual'],
      ['web1', 'ssh-config'],
    ])
    expect(list[1]).toMatchObject({ id: 'ssh-config:web1', host: '10.0.0.11', port: 2222, username: 'deploy' })
  })

  it('与自建条目指向同一目标时只保留自建条目', async () => {
    const { hosts, catalog } = await setup({ configEntries: [configHost()] })
    await hosts.add({
      name: 'duplicate',
      host: '10.0.0.11',
      port: 2222,
      username: 'deploy',
      auth: { kind: 'password', password: 'pw', remember: false },
    })

    const list = await catalog.list()
    expect(list).toHaveLength(1)
    expect(list[0]?.source).toBe('manual')
  })

  it('导入条目按 IdentityFile 判定为私钥认证', async () => {
    const { catalog } = await setup({
      configEntries: [configHost({ identityFiles: ['~/.ssh/id_web1'] })],
    })
    const list = await catalog.list()
    expect(list[0]?.authKind).toBe('privateKey')
    expect(list[0]?.hasStoredSecret).toBe(false)
  })

  it('显示名可以覆盖，且持久化', async () => {
    const { dir, catalog } = await setup({ configEntries: [configHost()] })
    await catalog.setAlias('web1', '生产入口')

    expect((await catalog.list())[0]?.name).toBe('生产入口')

    // 新建一个实例模拟重启，别名应仍然生效。
    const reopened = new HostCatalog({
      hosts: new HostsStore(dir, cipher),
      aliasesFile: join(dir, 'config-aliases.json'),
      loadConfigEntries: async () => [configHost()],
      readKeyFile: async () => undefined,
      defaultUsername: () => 'localuser',
    })
    expect((await reopened.list())[0]?.name).toBe('生产入口')
  })

  it('导入主机使用 IdentityFile 里的私钥解析认证', async () => {
    const { catalog } = await setup({
      configEntries: [configHost({ identityFiles: ['~/.ssh/id_web1', '~/.ssh/fallback'] })],
      files: { '~/.ssh/fallback': 'PRIVATE-KEY-CONTENT' },
    })

    await expect(catalog.resolve('ssh-config:web1')).resolves.toEqual({
      ok: true,
      target: { host: '10.0.0.11', port: 2222, username: 'deploy' },
      auth: { kind: 'privateKey', privateKey: 'PRIVATE-KEY-CONTENT' },
    })
  })

  it('私钥全部读不到时返回 key-unreadable', async () => {
    const { catalog } = await setup({ configEntries: [configHost({ identityFiles: ['~/.ssh/missing'] })] })
    await expect(catalog.resolve('ssh-config:web1')).resolves.toEqual({ ok: false, reason: 'key-unreadable' })
  })

  it('没有 IdentityFile 时需要一次性密码', async () => {
    const { catalog } = await setup({ configEntries: [configHost()] })

    await expect(catalog.resolve('ssh-config:web1')).resolves.toEqual({ ok: false, reason: 'missing-secret' })
    await expect(catalog.resolve('ssh-config:web1', 'one-shot')).resolves.toEqual({
      ok: true,
      target: { host: '10.0.0.11', port: 2222, username: 'deploy' },
      auth: { kind: 'password', password: 'one-shot' },
    })
  })

  it('通用兜底用户名生效，没有兜底时报 missing-username', async () => {
    const withDefault = await setup({
      configEntries: [configHost({ user: undefined })],
      defaultUsername: () => 'fallback',
    })
    await expect(withDefault.catalog.resolve('ssh-config:web1', 'pw')).resolves.toMatchObject({
      ok: true,
      target: { username: 'fallback' },
    })

    const noDefault = await setup({
      configEntries: [configHost({ user: undefined })],
      defaultUsername: () => '',
    })
    await expect(noDefault.catalog.resolve('ssh-config:web1', 'pw')).resolves.toEqual({
      ok: false,
      reason: 'missing-username',
    })
  })

  it('自建主机仍然走原来的凭据解析', async () => {
    const { hosts, catalog } = await setup()
    const summary = await hosts.add({
      name: 'box',
      host: 'box.local',
      username: 'ops',
      auth: { kind: 'password', password: 'pw', remember: true },
    })

    await expect(catalog.resolve(summary.id)).resolves.toMatchObject({
      ok: true,
      target: { host: 'box.local', port: 22, username: 'ops' },
      auth: { kind: 'password', password: 'pw' },
    })
  })

  it('未知 id 返回 unknown-host', async () => {
    const { catalog } = await setup()
    await expect(catalog.resolve('nope')).resolves.toEqual({ ok: false, reason: 'unknown-host' })
    await expect(catalog.resolve('ssh-config:ghost')).resolves.toEqual({ ok: false, reason: 'unknown-host' })
  })
})
