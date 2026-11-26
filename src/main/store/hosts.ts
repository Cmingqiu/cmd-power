import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AddHostInput, AuthKind, HostSummary } from '../../shared/ipc'
import type { SshAuth } from '../ssh/connect'
import { JsonStore } from './json-store'

/** 凭据加密能力。生产实现走 Electron 的 safeStorage，测试用可逆替身。 */
export type SecretCipher = {
  encrypt: (plain: string) => string
  decrypt: (cipher: string) => string
}

export type HostRecord = {
  id: string
  name: string
  host: string
  port: number
  username: string
  authKind: AuthKind
  /** 指向 secrets.json 里的密文键，绝不存原文。 */
  secretRef?: string
  passphraseRef?: string
  privateKeyPath?: string
  source: 'manual' | 'ssh-config'
}

type HostsFile = {
  schemaVersion: number
  hosts: HostRecord[]
}

type SecretsFile = {
  schemaVersion: number
  secrets: Record<string, string>
}

export type AuthLookup =
  | { ok: true; auth: SshAuth }
  | { ok: false; reason: 'unknown-host' | 'missing-secret' | 'key-unreadable' }

const HOSTS_SCHEMA = 1
const SECRETS_SCHEMA = 1

/**
 * 主机清单与凭据分离存储：hots.json 只放非敏感字段，
 * 密码/口令经 SecretCipher 加密后进 secrets.json。
 */
export class HostsStore {
  private readonly hosts: JsonStore<HostsFile>
  private readonly secrets: JsonStore<SecretsFile>

  constructor(directory: string, private readonly cipher: SecretCipher) {
    this.hosts = new JsonStore<HostsFile>(
      join(directory, 'hosts.json'),
      () => ({ schemaVersion: HOSTS_SCHEMA, hosts: [] }),
      (raw) => {
        const value = raw as Partial<HostsFile>
        return {
          schemaVersion: HOSTS_SCHEMA,
          hosts: Array.isArray(value.hosts) ? value.hosts : [],
        }
      },
    )
    this.secrets = new JsonStore<SecretsFile>(
      join(directory, 'secrets.json'),
      () => ({ schemaVersion: SECRETS_SCHEMA, secrets: {} }),
      (raw) => {
        const value = raw as Partial<SecretsFile>
        return {
          schemaVersion: SECRETS_SCHEMA,
          secrets: value.secrets && typeof value.secrets === 'object' ? value.secrets : {},
        }
      },
    )
  }

  async list(): Promise<HostSummary[]> {
    const { hosts } = await this.hosts.read()
    return hosts.map((host) => ({
      id: host.id,
      name: host.name,
      host: host.host,
      port: host.port,
      username: host.username,
      authKind: host.authKind,
      hasStoredSecret: Boolean(host.secretRef ?? host.passphraseRef ?? host.privateKeyPath),
      source: host.source,
    }))
  }

  async add(input: AddHostInput): Promise<HostSummary> {
    const id = randomUUID()
    const record: HostRecord = {
      id,
      name: input.name.trim() || input.host,
      host: input.host.trim(),
      port: input.port ?? 22,
      username: input.username.trim(),
      authKind: input.auth.kind,
      source: 'manual',
    }

    const secrets: Record<string, string> = {}
    if (input.auth.kind === 'password') {
      if (input.auth.remember) {
        record.secretRef = `host:${id}:password`
        secrets[record.secretRef] = this.cipher.encrypt(input.auth.password)
      }
    } else if (input.auth.kind === 'keyboardInteractive') {
      if (input.auth.remember) {
        record.secretRef = `host:${id}:password`
        secrets[record.secretRef] = this.cipher.encrypt(input.auth.password)
      }
    } else {
      record.privateKeyPath = input.auth.privateKeyPath.trim()
      if (input.auth.passphrase && input.auth.remember) {
        record.passphraseRef = `host:${id}:passphrase`
        secrets[record.passphraseRef] = this.cipher.encrypt(input.auth.passphrase)
      }
    }

    await this.hosts.update((current) => ({ ...current, hosts: [...current.hosts, record] }))
    if (Object.keys(secrets).length > 0) {
      await this.secrets.update((current) => ({ ...current, secrets: { ...current.secrets, ...secrets } }))
    }

    return (await this.list()).find((host) => host.id === id) as HostSummary
  }

  async remove(id: string): Promise<boolean> {
    const { hosts } = await this.hosts.read()
    const target = hosts.find((host) => host.id === id)
    if (!target) return false

    await this.hosts.write({ schemaVersion: HOSTS_SCHEMA, hosts: hosts.filter((host) => host.id !== id) })

    const refs = [target.secretRef, target.passphraseRef].filter((ref): ref is string => Boolean(ref))
    if (refs.length > 0) {
      await this.secrets.update((current) => {
        const next = { ...current.secrets }
        for (const ref of refs) delete next[ref]
        return { ...current, secrets: next }
      })
    }
    return true
  }

  /** 解析出可直接用于连接的认证信息。凭据只在主进程内存里出现。 */
  async resolveAuth(id: string): Promise<AuthLookup> {
    const { hosts } = await this.hosts.read()
    const host = hosts.find((candidate) => candidate.id === id)
    if (!host) return { ok: false, reason: 'unknown-host' }

    if (host.authKind === 'privateKey') {
      const privateKey = await this.readPrivateKey(host.privateKeyPath)
      if (!privateKey) return { ok: false, reason: 'key-unreadable' }
      const passphrase = host.passphraseRef ? await this.decryptSecret(host.passphraseRef) : undefined
      if (host.passphraseRef && passphrase === undefined) return { ok: false, reason: 'missing-secret' }
      return { ok: true, auth: { kind: 'privateKey', privateKey, passphrase } }
    }

    if (!host.secretRef) return { ok: false, reason: 'missing-secret' }
    const password = await this.decryptSecret(host.secretRef)
    if (password === undefined) return { ok: false, reason: 'missing-secret' }
    return {
      ok: true,
      auth:
        host.authKind === 'keyboardInteractive'
          ? { kind: 'keyboardInteractive', password }
          : { kind: 'password', password },
    }
  }

  async get(id: string): Promise<HostRecord | undefined> {
    const { hosts } = await this.hosts.read()
    return hosts.find((host) => host.id === id)
  }

  private async decryptSecret(ref: string): Promise<string | undefined> {
    const { secrets } = await this.secrets.read()
    const cipherText = secrets[ref]
    if (!cipherText) return undefined
    try {
      return this.cipher.decrypt(cipherText)
    } catch {
      return undefined
    }
  }

  private async readPrivateKey(path: string | undefined): Promise<string | undefined> {
    if (!path) return undefined
    try {
      return await readFile(path, 'utf8')
    } catch {
      return undefined
    }
  }
}
