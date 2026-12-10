import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ShellEvent, ShellSession } from '../ssh/session'

/** 本地终端实际运行的可执行文件、参数与显示名（状态栏用）。 */
export type LocalShellTarget = {
  file: string
  args: string[]
  name: string
}

/** pty 进程的最小形状：只保留会话层需要的部分，便于单测注入假实现。 */
export type PtyProcess = {
  readonly pid: number
  onData: (listener: (data: string) => void) => { dispose: () => void }
  onExit: (listener: (event: { exitCode: number; signal?: number }) => void) => { dispose: () => void }
  write: (data: string | Buffer) => void
  resize: (cols: number, rows: number) => void
  kill: (signal?: string) => void
}

export type PtySpawnOptions = {
  name: string
  cols: number
  rows: number
  cwd: string
  env: Record<string, string | undefined>
}

/** 注入点：默认懒加载 node-pty，单测传入假 pty 时不触碰原生模块。 */
export type PtySpawn = (file: string, args: string[], options: PtySpawnOptions) => PtyProcess | Promise<PtyProcess>

export type LocalShell = ShellSession & {
  readonly name: string
  readonly pid: number
  /** 实际 spawn 的工作目录：上下文栏与本地文件面板用它做路径降级。 */
  readonly cwd: string
}

export type ResolveLocalShellInput = {
  /** 设置里的 shell 路径；非空优先于探测。 */
  configured: string
  configuredArgs: string
  platform?: NodeJS.Platform
  /** 命令名 → 绝对路径；返回 undefined 表示找不到。默认按 PATH 搜索。 */
  which?: (command: string) => string | undefined
  env?: NodeJS.ProcessEnv
}

const WINDOWS_SHELLS = ['pwsh.exe', 'powershell.exe', 'cmd.exe'] as const
const WINDOWS_SHELL_FALLBACK = 'cmd.exe'
const POSIX_FALLBACK = '/bin/sh'
const TERM = 'xterm-256color'

/** 空格切分参数，支持双引号包裹；未闭合的引号把剩余内容当成一个参数。 */
export function parseLocalShellArgs(raw: string): string[] {
  const args: string[] = []
  let current = ''
  let quoted = false
  let hasToken = false

  for (const char of raw) {
    if (quoted) {
      if (char === '"') quoted = false
      else current += char
      continue
    }
    if (char === '"') {
      quoted = true
      hasToken = true
      continue
    }
    if (/\s/.test(char)) {
      if (hasToken) {
        args.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    current += char
    hasToken = true
  }

  if (hasToken) args.push(current)
  return args
}

export function resolveLocalShell(input: ResolveLocalShellInput): LocalShellTarget {
  const platform = input.platform ?? process.platform
  const env = input.env ?? process.env
  const configured = input.configured.trim()
  const args = parseLocalShellArgs(input.configuredArgs)

  if (configured) return { file: configured, args, name: shellDisplayName(configured) }

  const which = input.which ?? ((command: string) => findOnPath(command, env, platform))
  if (platform === 'win32') {
    for (const command of WINDOWS_SHELLS) {
      const found = which(command)
      if (found) return { file: found, args, name: shellDisplayName(found) }
    }
    return { file: WINDOWS_SHELL_FALLBACK, args, name: shellDisplayName(WINDOWS_SHELL_FALLBACK) }
  }

  const shellFromEnv = env['SHELL']?.trim()
  const file = shellFromEnv && shellFromEnv.length > 0 ? shellFromEnv : POSIX_FALLBACK
  return { file, args, name: shellDisplayName(file) }
}

export type OpenLocalShellOptions = {
  cols: number
  rows: number
  localShell?: string
  localShellArgs?: string
  onOutput: (chunk: Buffer) => void
  onEvent: (event: ShellEvent) => void
  /** 默认家目录：本地终端从用户主目录起步。 */
  cwd?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  which?: (command: string) => string | undefined
  spawnPty?: PtySpawn
}

/** 起一个真 PTY 的本地 shell；对外形状与 SSH 的 ShellSession 一致。 */
export async function openLocalShell(options: OpenLocalShellOptions): Promise<LocalShell> {
  const target = resolveLocalShell({
    configured: options.localShell ?? '',
    configuredArgs: options.localShellArgs ?? '',
    platform: options.platform,
    which: options.which,
    env: options.env,
  })
  const size = normalizeSize(options.cols, options.rows)
  const spawn = options.spawnPty ?? spawnNodePty
  const cwd = options.cwd ?? homedir()

  const pty = await spawn(target.file, target.args, {
    name: TERM,
    cols: size.cols,
    rows: size.rows,
    cwd,
    env: { ...(options.env ?? process.env), TERM },
  })

  let closed = false
  pty.onData((data) => {
    options.onOutput(Buffer.from(data, 'utf8'))
  })
  pty.onExit(({ exitCode, signal }) => {
    if (closed) return
    closed = true
    options.onEvent(signal === undefined ? { type: 'exit', code: exitCode } : { type: 'exit', code: exitCode, signal: String(signal) })
  })

  return {
    name: target.name,
    pid: pty.pid,
    cwd,
    write(data) {
      if (closed) return
      pty.write(data)
    },
    resize(cols, rows) {
      if (closed) return
      const next = normalizeSize(cols, rows)
      pty.resize(next.cols, next.rows)
    },
    close() {
      if (closed) return
      closed = true
      try {
        pty.kill()
      } catch {
        // 进程可能已经自行退出。
      }
    },
    get closed() {
      return closed
    },
  }
}

/** pty 尺寸不能为 0：非法值按 80x24 兜底，其余至少 1。 */
function normalizeSize(cols: number, rows: number): { cols: number; rows: number } {
  return {
    cols: Number.isFinite(cols) ? Math.max(1, Math.floor(cols)) : 80,
    rows: Number.isFinite(rows) ? Math.max(1, Math.floor(rows)) : 24,
  }
}

async function spawnNodePty(file: string, args: string[], options: PtySpawnOptions): Promise<PtyProcess> {
  const pty = await import('node-pty')
  return pty.spawn(file, args, options)
}

/** `C:\Program Files\Git\bin\bash.exe` → `bash`；状态栏显示用。 */
function shellDisplayName(file: string): string {
  const base = file.split(/[\\/]/).pop() || file
  return base.toLowerCase().endsWith('.exe') ? base.slice(0, -4) : base
}

function findOnPath(command: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | undefined {
  if (command.includes('/') || command.includes('\\')) return existsSync(command) ? command : undefined

  const searchPath = pickEnv(env, 'PATH') ?? ''
  const separator = platform === 'win32' ? ';' : ':'
  const extensions =
    platform === 'win32' ? (pickEnv(env, 'PATHEXT') ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean) : ['']

  for (const directory of searchPath.split(separator).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = join(directory, command.toLowerCase().endsWith(extension.toLowerCase()) ? command : `${command}${extension}`)
      if (existsSync(candidate)) return candidate
    }
  }
  return undefined
}

/** Windows 的 PATH 键名大小写不固定（PATH / Path），统一按忽略大小写查找。 */
function pickEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === name.toLowerCase())
  return key ? env[key] : undefined
}
