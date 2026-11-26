import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { HostSummary } from '../../shared/ipc'
import type { SshAuth } from '../ssh/connect'
import { JsonStore } from '../store/json-store'
import type { HostsStore } from '../store/hosts'
import { loadSshConfig, type EffectiveHost } from './ssh-config'

type AliasesFile = {
  schemaVersion: number
  aliases: Record<string, string>
}

export type CatalogTarget = {
  host: string
  port: number
  username: string
}

export type ResolvedHost =
  | { ok: true; target: CatalogTarget; auth: SshAuth }
  | { ok: false; reason: 'unknown-host' | 'missing-secret' | 'key-unreadable' | 'missing-username' }

export type HostCatalogDeps = {
  hosts: HostsStore
  aliasesFile: string
  /** 读取 `~/.ssh/config` 的有效主机；注入便于测试。 */
  loadConfigEntries?: () => Promise<EffectiveHost[]>
  readKeyFile?: (path: string) => Promise<string | undefined>
  /** ssh config 没写 User 时的兜底用户名（一般是本机登录名）。 */
  defaultUsername?: () => string
}

const CONFIG_PREFIX = 'ssh-config:'
const ALIASES_SCHEMA = 1

/**
 * 主机清单的合并视图：应用内条目 + `~/.ssh/config` 导入条目。
 * 导入条目只读（连接参数以配置文件为准），只允许改显示名。
 */
export class HostCatalog {
  private readonly aliases: JsonStore<AliasesFile>
  private readonly loadConfigEntries: () => Promise<EffectiveHost[]>
  private readonly readKeyFile: (path: string) => Promise<string | undefined>
  private readonly defaultUsername: () => string

  constructor(private readonly deps: HostCatalogDeps) {
    this.aliases = new JsonStore<AliasesFile>(
      deps.aliasesFile,
      () => ({ schemaVersion: ALIASES_SCHEMA, aliases: {} }),
      (raw) => {
        const value = raw as Partial<AliasesFile>
        return { schemaVersion: ALIASES_SCHEMA, aliases: value.aliases ?? {} }
      },
    )
    this.loadConfigEntries =
      deps.loadConfigEntries ??
      (async () => {
        const config = await loadSshConfig()
        return config.hosts()
      })
    this.readKeyFile = deps.readKeyFile ?? (async (path) => {
      try {
        return await readFile(expandHome(path), 'utf8')
      } catch {
        return undefined
      }
    })
    this.defaultUsername = deps.defaultUsername ?? (() => process.env['USERNAME'] ?? process.env['USER'] ?? '')
  }

  static isConfigHost(id: string): boolean {
    return id.startsWith(CONFIG_PREFIX)
  }

  async list(): Promise<HostSummary[]> {
    const manual = await this.deps.hosts.list()
    const aliases = (await this.aliases.read()).aliases
    const configEntries = await this.loadConfigEntries()

    const seen = new Set(manual.map((host) => `${host.username}@${host.host}:${host.port}`))
    const imported: HostSummary[] = []

    for (const entry of configEntries) {
      const username = entry.user ?? this.defaultUsername()
      const identity = `${username}@${entry.hostName}:${entry.port}`
      // 与自建条目指向同一目标时，以自建条目为准，避免清单里出现两条一样的连接。
      if (seen.has(identity)) continue
      seen.add(identity)
      imported.push({
        id: `${CONFIG_PREFIX}${entry.alias}`,
        name: aliases[entry.alias] ?? entry.alias,
        host: entry.hostName,
        port: entry.port,
        username,
        authKind: entry.identityFiles.length > 0 ? 'privateKey' : 'password',
        hasStoredSecret: false,
        source: 'ssh-config',
      })
    }

    return [...manual, ...imported]
  }

  /** 只允许给导入条目改显示名；连接参数保持与配置文件一致。 */
  async setAlias(alias: string, displayName: string): Promise<void> {
    const trimmed = displayName.trim()
    await this.aliases.update((current) => {
      const next = { ...current.aliases }
      if (trimmed) next[alias] = trimmed
      else delete next[alias]
      return { ...current, aliases: next }
    })
  }

  async resolve(id: string, overridePassword?: string): Promise<ResolvedHost> {
    if (!HostCatalog.isConfigHost(id)) return await this.resolveManual(id, overridePassword)

    const alias = id.slice(CONFIG_PREFIX.length)
    const entries = await this.loadConfigEntries()
    const entry = entries.find((candidate) => candidate.alias === alias)
    if (!entry) return { ok: false, reason: 'unknown-host' }

    const username = entry.user ?? this.defaultUsername()
    if (!username) return { ok: false, reason: 'missing-username' }
    const target: CatalogTarget = { host: entry.hostName, port: entry.port, username }

    if (entry.identityFiles.length > 0) {
      for (const candidate of entry.identityFiles) {
        const privateKey = await this.readKeyFile(candidate)
        if (privateKey) return { ok: true, target, auth: { kind: 'privateKey', privateKey } }
      }
      return { ok: false, reason: 'key-unreadable' }
    }

    if (overridePassword !== undefined) {
      return { ok: true, target, auth: { kind: 'password', password: overridePassword } }
    }
    return { ok: false, reason: 'missing-secret' }
  }

  private async resolveManual(id: string, overridePassword?: string): Promise<ResolvedHost> {
    const record = await this.deps.hosts.get(id)
    if (!record) return { ok: false, reason: 'unknown-host' }
    const target: CatalogTarget = { host: record.host, port: record.port, username: record.username }

    const lookup = await this.deps.hosts.resolveAuth(id)
    if (lookup.ok) return { ok: true, target, auth: lookup.auth }
    if (lookup.reason === 'missing-secret' && overridePassword !== undefined) {
      const auth: SshAuth =
        record.authKind === 'keyboardInteractive'
          ? { kind: 'keyboardInteractive', password: overridePassword }
          : { kind: 'password', password: overridePassword }
      return { ok: true, target, auth }
    }
    return { ok: false, reason: lookup.reason }
  }
}

function expandHome(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}
