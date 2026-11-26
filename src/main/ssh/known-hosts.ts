import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export type KnownHostEntry = {
  /** 已按 OpenSSH 规则格式化的主机键：22 端口为 host，其余为 [host]:port。 */
  host: string
  keyType: string
  keyBase64: string
}

export type HostKeyStatus = 'known-match' | 'known-mismatch' | 'unknown'

/** OpenSSH 的主机键规则：默认端口 22 用裸 host，其他端口用 [host]:port。 */
export function hostPattern(host: string, port: number): string {
  return port === 22 ? host : `[${host}]:${port}`
}

/** OpenSSH 风格指纹：SHA256 后 base64，去掉补位的 `=`。 */
export function fingerprintSha256(keyBase64: string): string {
  const digest = createHash('sha256').update(Buffer.from(keyBase64, 'base64')).digest('base64')
  return `SHA256:${digest.replace(/=+$/, '')}`
}

export function evaluateHostKey(
  entries: readonly KnownHostEntry[],
  pattern: string,
  keyType: string,
  keyBase64: string,
): HostKeyStatus {
  const known = entries.find((entry) => entry.host === pattern)
  if (!known) return 'unknown'
  return known.keyType === keyType && known.keyBase64 === keyBase64 ? 'known-match' : 'known-mismatch'
}

export function parseKnownHosts(text: string): KnownHostEntry[] {
  const entries: KnownHostEntry[] = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const [host, keyType, keyBase64] = trimmed.split(/\s+/)
    if (!host || !keyType || !keyBase64) continue
    entries.push({ host, keyType, keyBase64 })
  }
  return entries
}

export function serializeKnownHosts(entries: readonly KnownHostEntry[]): string {
  return entries.map((entry) => `${entry.host} ${entry.keyType} ${entry.keyBase64}`).join('\n')
}

/**
 * 已知主机记录，落 OpenSSH 明文格式，便于用户用系统工具比对。
 * 写盘采用临时文件 + rename，避免中途崩溃留下半个文件。
 */
export class KnownHostsFile {
  private entries: KnownHostEntry[] = []
  private loaded = false

  constructor(private readonly filePath: string) {}

  async load(): Promise<readonly KnownHostEntry[]> {
    if (!this.loaded) {
      try {
        this.entries = parseKnownHosts(await readFile(this.filePath, 'utf8'))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        this.entries = []
      }
      this.loaded = true
    }
    return this.entries
  }

  async list(): Promise<readonly KnownHostEntry[]> {
    return this.load()
  }

  async find(pattern: string): Promise<KnownHostEntry | undefined> {
    await this.load()
    return this.entries.find((entry) => entry.host === pattern)
  }

  async upsert(entry: KnownHostEntry): Promise<void> {
    await this.load()
    this.entries = [...this.entries.filter((existing) => existing.host !== entry.host), entry]
    await this.flush()
  }

  async remove(pattern: string): Promise<boolean> {
    await this.load()
    const next = this.entries.filter((entry) => entry.host !== pattern)
    const removed = next.length !== this.entries.length
    if (removed) {
      this.entries = next
      await this.flush()
    }
    return removed
  }

  private async flush(): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true })
    const tempPath = `${this.filePath}.tmp`
    await writeFile(tempPath, serializeKnownHosts(this.entries), 'utf8')
    await rename(tempPath, this.filePath)
  }
}
