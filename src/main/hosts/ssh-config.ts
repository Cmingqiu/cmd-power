import { readFile as readFileFs } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve as resolvePath } from 'node:path'

/** 读取配置与展开 glob 的能力，注入后便于脱离文件系统测试。 */
export type ConfigLoader = {
  readFile: (absolutePath: string) => Promise<string | undefined>
  glob: (pattern: string) => Promise<string[]>
}

export type SshConfigEntry = {
  /** 该段的 Host 模式；`Host *` 这类通配段只作默认值，不生成主机条目。 */
  patterns: string[]
  /** 键统一小写，值按出现顺序保留（OpenSSH 的「先到先得」语义）。 */
  options: Map<string, string[]>
  sourceFile: string
  line: number
  kind: 'host' | 'match-default'
}

export type EffectiveHost = {
  alias: string
  hostName: string
  port: number
  user?: string
  identityFiles: string[]
  hostKeyAlias?: string
  sourceFile: string
}

const WILDCARD = /[*?[\]!]/

/** 逐行解析 OpenSSH 客户端配置，Include 在出现位置就地展开。 */
export async function parseSshConfig(
  text: string,
  sourceFile: string,
  loader: ConfigLoader,
  seen: Set<string> = new Set(),
): Promise<SshConfigEntry[]> {
  if (seen.has(sourceFile)) return []
  seen.add(sourceFile)

  const entries: SshConfigEntry[] = []
  let current: SshConfigEntry | undefined

  const flush = (): void => {
    if (current) entries.push(current)
    current = undefined
  }

  for (const [index, rawLine] of text.split(/\r?\n/).entries()) {
    const line = stripComment(rawLine).trim()
    if (!line) continue

    const tokens = tokenize(line)
    if (tokens.length === 0) continue
    const keyword = tokens[0]?.toLowerCase() ?? ''
    const values = tokens.slice(1)

    if (keyword === 'host') {
      flush()
      current = { patterns: values, options: new Map(), sourceFile, line: index + 1, kind: 'host' }
      continue
    }

    if (keyword === 'match') {
      flush()
      // 只有「匹配一切」的 Match 段可以安全地当默认值；带条件的 Match 需要连接上下文，MVP 忽略。
      const condition = values.join(' ').toLowerCase()
      const unconditional = condition === 'all' || condition === 'final' || condition === 'all final'
      current = {
        patterns: [],
        options: new Map(),
        sourceFile,
        line: index + 1,
        kind: 'match-default',
      }
      if (!unconditional) current = undefined
      continue
    }

    if (keyword === 'include') {
      // Include 视为就地插入：先把当前段收尾，保证「先到先得」的顺序不乱。
      flush()
      const included = await expandInclude(values, sourceFile, loader)
      for (const includedFile of included) {
        const content = await loader.readFile(includedFile)
        if (content === undefined) continue
        entries.push(...(await parseSshConfig(content, includedFile, loader, seen)))
      }
      continue
    }

    if (!current) continue
    const key = keyword
    const value = values.join(' ')
    const bucket = current.options.get(key)
    if (bucket) bucket.push(value)
    else current.options.set(key, [value])
  }

  flush()
  return entries
}

export class SshConfig {
  constructor(private readonly entries: SshConfigEntry[]) {}

  /** 可被当作主机条目的段：Host 段里不含通配符的模式。同名别名只保留第一次出现。 */
  hosts(): EffectiveHost[] {
    const result: EffectiveHost[] = []
    const seen = new Set<string>()
    for (const entry of this.entries) {
      if (entry.kind !== 'host') continue
      for (const pattern of entry.patterns) {
        if (WILDCARD.test(pattern) || pattern.startsWith('!')) continue
        if (seen.has(pattern)) continue
        seen.add(pattern)
        result.push(this.effective(pattern, entry))
      }
    }
    return result
  }

  /** 解析某个别名的最终生效参数：按出现顺序匹配，每个键先到先得。 */
  resolve(alias: string): EffectiveHost | undefined {
    return this.hosts().find((host) => host.alias === alias)
  }

  private effective(alias: string, origin: SshConfigEntry): EffectiveHost {
    const merged = new Map<string, string>()
    for (const entry of this.entries) {
      if (!matchesEntry(entry, alias)) continue
      for (const [key, values] of entry.options) {
        if (merged.has(key)) continue
        const first = values[0]
        if (first !== undefined) merged.set(key, first)
      }
    }

    const identityFiles = this.collectAll('identityfile', alias)
    const hostName = merged.get('hostname') ?? alias
    const port = Number.parseInt(merged.get('port') ?? '22', 10)

    return {
      alias,
      hostName,
      port: Number.isFinite(port) ? port : 22,
      user: merged.get('user'),
      identityFiles,
      hostKeyAlias: merged.get('hostkeyalias'),
      sourceFile: origin.sourceFile,
    }
  }

  /** IdentityFile 可以出现多次，需要按匹配顺序全量收集。 */
  private collectAll(key: string, alias: string): string[] {
    const values: string[] = []
    for (const entry of this.entries) {
      if (!matchesEntry(entry, alias)) continue
      for (const value of entry.options.get(key) ?? []) {
        if (!values.includes(value)) values.push(value)
      }
    }
    return values
  }
}

export function createFileLoader(): ConfigLoader {
  return {
    readFile: async (absolutePath) => {
      try {
        return await readFileFs(absolutePath, 'utf8')
      } catch {
        // OpenSSH 对缺失的 Include 文件只警告不报错，这里同样按空处理。
        return undefined
      }
    },
    glob: async (pattern) => {
      const { glob } = await import('node:fs/promises')
      const matches: string[] = []
      for await (const match of glob(pattern)) matches.push(match)
      return matches.sort()
    },
  }
}

/** 默认入口：读取 `~/.ssh/config`，文件不存在时返回空配置。 */
export async function loadSshConfig(
  configPath = join(homedir(), '.ssh', 'config'),
  loader: ConfigLoader = createFileLoader(),
): Promise<SshConfig> {
  const text = await loader.readFile(configPath)
  if (text === undefined) return new SshConfig([])
  return new SshConfig(await parseSshConfig(text, configPath, loader))
}

function matchesEntry(entry: SshConfigEntry, alias: string): boolean {
  if (entry.kind === 'match-default') return true
  let matched = false
  for (const pattern of entry.patterns) {
    if (pattern.startsWith('!')) {
      if (wildcardMatch(pattern.slice(1), alias)) return false
      continue
    }
    if (wildcardMatch(pattern, alias)) matched = true
  }
  return matched
}

/** OpenSSH 的 Host 模式匹配：`*` 任意串，`?` 单字符，其余按字面。 */
function wildcardMatch(pattern: string, value: string): boolean {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp(`^${escaped}$`).test(value)
}

/** `#` 在引号外开始注释；OpenSSH 也允许行内注释。 */
function stripComment(line: string): string {
  let quote: '"' | "'" | undefined
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (quote) {
      if (char === quote) quote = undefined
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === '#') return line.slice(0, index)
  }
  return line
}

/** 支持 `Key Value` 与 `Key=Value`，并保留引号内的空格。 */
function tokenize(line: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | undefined
  let hasToken = false

  const push = (): void => {
    if (hasToken) tokens.push(current)
    current = ''
    hasToken = false
  }

  for (const char of line) {
    if (quote) {
      if (char === quote) quote = undefined
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      hasToken = true
      continue
    }
    if (char === '=') {
      // OpenSSH 同时接受 `Key Value` 与 `Key=Value`。
      push()
      continue
    }
    if (/\s/.test(char)) {
      push()
      continue
    }
    current += char
    hasToken = true
  }
  push()
  return tokens
}

async function expandInclude(values: string[], sourceFile: string, loader: ConfigLoader): Promise<string[]> {
  const results: string[] = []
  for (const value of values) {
    const expanded = expandHome(value)
    const base = isAbsolute(expanded) ? expanded : resolvePath(dirname(sourceFile), expanded)
    if (WILDCARD.test(expanded)) {
      results.push(...(await loader.glob(base)))
    } else {
      results.push(base)
    }
  }
  return results
}

function expandHome(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}
