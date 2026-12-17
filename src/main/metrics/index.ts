import { cpus, freemem, totalmem } from 'node:os'
import {
  EMPTY_METRICS,
  levelOf,
  sameMetricSource,
  type MetricsTarget,
  type SystemMetrics,
} from '../../shared/metrics'

/** 单核累计 CPU 时间，与 os.cpus()[i].times 同构；整机差分时按全部核心合计。 */
export type CpuTimes = { user: number; nice: number; sys: number; idle: number; irq: number }

/** 整机内存快照（字节）。 */
export type MemoryReading = { total: number; free: number }

export type MetricsExec = (sessionId: string, command: string, timeoutMs: number) => Promise<unknown>

export type MetricsOptions = {
  /** 推送展示口径的指标；只在展示值或来源变化时调用。 */
  send: (metrics: SystemMetrics) => void
  /** 当前采样目标：本地 / 无会话为本机，SSH 页签带 hostId 与已连接的 sessionId。 */
  getTarget: () => MetricsTarget
  /** 应用内默认由接线层注入 sessions.exec；单测注入假实现。 */
  exec: MetricsExec
  now?: () => number
  cpuSnapshot?: () => readonly CpuTimes[]
  memorySnapshot?: () => MemoryReading
  intervalMs?: number
  probeIntervalMs?: number
  /** 远端命令（/proc 读取与 RTT echo）的超时；两条命令共用。 */
  probeTimeoutMs?: number
}

export type MetricsSampler = {
  /** 立即采样一轮（本机快照 + 到期/新目标的远端读数 + 到期的 RTT 探测）；可手动 await，重入时复用进行中的那一轮。 */
  tick: () => Promise<void>
  start: () => void
  stop: () => void
  /**
   * 渲染层切换活动会话时调用：目标变化时按来源清空 / 保留读数并重置相应节拍，只按当前快照推送；
   * 不采样 CPU/内存、不发起探测（避免额外开销，也避免测试注入被真实采样覆盖）。
   * 调用方需同步 getTarget 的返回值（ipc 的 handler 先更新目标状态再调用本方法）。
   */
  setTarget: (target: MetricsTarget) => void
}

const DEFAULT_INTERVAL_MS = 2000
const DEFAULT_PROBE_INTERVAL_MS = 5000
const DEFAULT_PROBE_TIMEOUT_MS = 1500
const PROBE_COMMAND = 'echo'
/** 远端 CPU/内存采样：一条命令读两个 proc 文件，不在远端 sleep 等采样窗口。 */
export const REMOTE_METRICS_COMMAND = 'cat /proc/stat /proc/meminfo'
const GIB = 1024 ** 3
/** RTT 推送迟滞：与上次推送值相差 ≥5ms 才推送；跨阈值级别时不受此限。 */
const RTT_PUSH_DELTA_MS = 5

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

/** 整机 CPU 使用率（0–100 的整数）：两轮累计时间差分，比例按全部核心合计，而不是各核平均。 */
function cpuPercent(previous: readonly CpuTimes[], next: readonly CpuTimes[]): number | null {
  if (previous.length === 0 || previous.length !== next.length) return null
  let idleDelta = 0
  let totalDelta = 0
  for (let index = 0; index < next.length; index += 1) {
    const before = previous[index]
    const after = next[index]
    if (!before || !after) return null
    const idle = after.idle - before.idle
    idleDelta += idle
    totalDelta +=
      after.user - before.user + (after.nice - before.nice) + (after.sys - before.sys) + idle + (after.irq - before.irq)
  }
  // 两轮之间没有时间推进时没有口径可言，按取不到处理。
  if (totalDelta <= 0) return null
  return Math.min(100, Math.max(0, Math.round((1 - idleDelta / totalDelta) * 100)))
}

/**
 * 解析 Linux `/proc/stat` 的汇总 `cpu` 行（第一行）。
 * 字段：user nice system idle iowait irq softirq steal guest guest_nice。
 * iowait 视作空闲；softirq / steal 视作非空闲；guest 与 guest_nice 已计入 user / nice，不重复相加。
 * 缺汇总行、字段不足或出现非法数字时返回 null。
 */
export function parseProcStat(stdout: string): CpuTimes | null {
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!/^cpu\s/.test(line)) continue
    const parts = line.split(/\s+/)
    const numbers = parts.slice(1).map(Number)
    if (numbers.length < 4 || numbers.some((value) => !Number.isFinite(value) || value < 0)) return null
    const [user = 0, nice = 0, sys = 0, idle = 0, iowait = 0, irq = 0, softirq = 0, steal = 0] = numbers
    return { user, nice, sys, idle: idle + iowait, irq: irq + softirq + steal }
  }
  return null
}

function readKb(stdout: string, key: string): number | null {
  const match = new RegExp(`^${key}:\\s+(\\d+)\\s+kB\\s*$`, 'm').exec(stdout)
  if (!match) return null
  const value = Number(match[1])
  return Number.isFinite(value) ? value * 1024 : null
}

/** 解析 `/proc/meminfo` 的 MemTotal 与 MemAvailable（kB → 字节）；缺任一字段返回 null。 */
export function parseProcMeminfo(stdout: string): MemoryReading | null {
  const total = readKb(stdout, 'MemTotal')
  const available = readKb(stdout, 'MemAvailable')
  if (total === null || available === null) return null
  return { total, free: available }
}

/** 取 exec 返回值的 stdout；兼容 `{ stdout }` 与直接字符串两种注入。 */
function stdoutOf(result: unknown): string | null {
  if (typeof result === 'string') return result
  if (result !== null && typeof result === 'object') {
    const stdout = (result as { stdout?: unknown }).stdout
    if (typeof stdout === 'string') return stdout
  }
  return null
}

function readMemory(reading: MemoryReading): { used: number; total: number } | null {
  const { total, free } = reading
  if (!Number.isFinite(total) || !Number.isFinite(free) || total <= 0 || free < 0) return null
  return {
    used: round1(Math.max(0, total - free) / GIB),
    total: round1(total / GIB),
  }
}

/** exec 自身已带超时；这里再兜一层，保证注入的 exec 不守约时也不会永久占住单飞位。 */
async function withTimeout<T>(pending: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('metrics probe timeout')), timeoutMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** RTT 与上次推送值相比是否需要推送：null↔值、相差 ≥5ms、或 ok/warn/danger 级别变化。 */
function rttNeedsPush(next: number | null, previous: number | null): boolean {
  if (next === previous) return false
  if (next === null || previous === null) return true
  if (Math.abs(next - previous) >= RTT_PUSH_DELTA_MS) return true
  // 级别变化必须推送：否则 49→50ms 越界时颜色会滞后到下一次 ≥5ms 抖动。
  return levelOf('network', next) !== levelOf('network', previous)
}

/** 来源变化必推；CPU/内存按展示精度（已是整数量化值）变化即推；RTT 走迟滞规则。 */
function shouldEmit(current: SystemMetrics, previous: SystemMetrics): boolean {
  if (!sameMetricSource(current.source, previous.source)) return true
  if (current.cpu !== previous.cpu) return true
  if (current.memoryUsed !== previous.memoryUsed || current.memoryTotal !== previous.memoryTotal) return true
  return rttNeedsPush(current.rtt, previous.rtt)
}

function sameTarget(a: MetricsTarget, b: MetricsTarget): boolean {
  if (a.kind === 'local') return b.kind === 'local'
  if (b.kind === 'local') return false
  return a.hostId === b.hostId && a.sessionId === b.sessionId
}

/**
 * 系统指标采样器：本机整机 CPU/内存每 2s 采样（后台常跑，本地页签立即恢复）；
 * 当前活动且已连接的 SSH 会话每 2s 复用已有连接读 `/proc/stat`、`/proc/meminfo` 取远端整机值；
 * RTT 仍是 5s 对活动 SSH 会话做一次 `echo` 往返计时。
 * 对外只推送展示精度下的值（CPU 整数、内存 0.1GB、RTT 整数毫秒），并带来源（本机 / SSH hostId）。
 */
export function createMetrics(options: MetricsOptions): MetricsSampler {
  const {
    send,
    getTarget,
    exec,
    now = Date.now,
    cpuSnapshot = () => cpus().map((cpu) => cpu.times),
    memorySnapshot = () => ({ total: totalmem(), free: freemem() }),
    intervalMs = DEFAULT_INTERVAL_MS,
    probeIntervalMs = DEFAULT_PROBE_INTERVAL_MS,
    probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  } = options

  let rtt: number | null = null

  // 本机整机读数：每轮都在后台刷新，只在目标是本地时展示。
  let localPreviousCpu: CpuTimes[] | null = null
  let localCpu: number | null = null
  let localMemoryUsed: number | null = null
  let localMemoryTotal: number | null = null

  // 当前 SSH 主机的读数；换主机 / 断连 / 切本地后再回 SSH 都重新建基线。
  let remotePreviousCpu: CpuTimes[] | null = null
  let remoteCpu: number | null = null
  let remoteMemoryUsed: number | null = null
  let remoteMemoryTotal: number | null = null

  /** undefined 表示还没看过目标；之后始终保存当前目标。 */
  let target: MetricsTarget | undefined
  let lastProbeAt: number | null = null
  /** 初始视为已推送全 null 的本机快照：首轮若仍全 null 不产生无意义推送。 */
  let lastSent: SystemMetrics = { ...EMPTY_METRICS }
  let tickInFlight: Promise<void> | null = null
  let probeInFlight: Promise<void> | null = null
  let sampleTimer: ReturnType<typeof setInterval> | null = null
  let probeTimer: ReturnType<typeof setInterval> | null = null

  const snapshot = (): SystemMetrics => {
    if (target?.kind === 'ssh') {
      return {
        source: { kind: 'ssh', hostId: target.hostId },
        cpu: remoteCpu,
        memoryUsed: remoteMemoryUsed,
        memoryTotal: remoteMemoryTotal,
        rtt: target.sessionId === null ? null : rtt,
      }
    }
    return {
      source: { kind: 'local' },
      cpu: localCpu,
      memoryUsed: localMemoryUsed,
      memoryTotal: localMemoryTotal,
      rtt: null,
    }
  }

  const emitIfChanged = (): void => {
    const current = snapshot()
    if (!shouldEmit(current, lastSent)) return
    lastSent = current
    try {
      send({ ...current })
    } catch {
      // 窗口可能已销毁；采样继续，不因推送失败中断。
    }
  }

  const resetRemote = (): void => {
    remotePreviousCpu = null
    remoteCpu = null
    remoteMemoryUsed = null
    remoteMemoryTotal = null
  }

  /**
   * 目标变化时更新状态：来源变了立即清空（本机 → 本地已有读数可直接显示；SSH → 先 —）；
   * 同一主机的已连接 SSH 页签之间切换保留 CPU/内存，仅重置 RTT。
   */
  const applyTarget = (next: MetricsTarget): void => {
    const previous = target
    target = next
    if (previous === undefined) {
      if (next.kind === 'ssh') {
        resetRemote()
        rtt = null
        lastProbeAt = null
      }
      return
    }
    if (sameTarget(previous, next)) return
    if (next.kind === 'local') {
      rtt = null
      lastProbeAt = null
      return
    }
    if (previous.kind !== 'ssh' || previous.hostId !== next.hostId) {
      resetRemote()
      rtt = null
      lastProbeAt = null
      return
    }
    if (next.sessionId === null) {
      // SSH 连接中 / 已断开：一律 —，并让重连后的第一份快照重新建基线。
      resetRemote()
      rtt = null
      lastProbeAt = null
      return
    }
    if (previous.sessionId !== next.sessionId) {
      // 同一主机换页签：CPU/内存连续；RTT 沿用旧行为按会话重探。
      rtt = null
      lastProbeAt = null
    }
  }

  const syncTarget = (): MetricsTarget => {
    const next = getTarget()
    if (target === undefined || !sameTarget(target, next)) applyTarget(next)
    return next
  }

  const sampleLocal = (): void => {
    try {
      const next = cpuSnapshot().map((times) => ({ ...times }))
      localCpu = localPreviousCpu ? cpuPercent(localPreviousCpu, next) : null
      localPreviousCpu = next
    } catch {
      localCpu = null
    }
    try {
      const reading = readMemory(memorySnapshot())
      localMemoryUsed = reading ? reading.used : null
      localMemoryTotal = reading ? reading.total : null
    } catch {
      localMemoryUsed = null
      localMemoryTotal = null
    }
  }

  /** 读一次当前活动 SSH 主机的 `/proc`；await 之后目标可能已变，过期结果必须丢弃。 */
  const sampleRemote = async (sessionId: string, hostId: string): Promise<void> => {
    let result: unknown
    try {
      result = await withTimeout(exec(sessionId, REMOTE_METRICS_COMMAND, probeTimeoutMs), probeTimeoutMs)
    } catch {
      // 只有仍在同一主机、同一会话上才把旧读数清掉；切走后的失败不影响新来源。
      if (target?.kind === 'ssh' && target.hostId === hostId && target.sessionId === sessionId) {
        remoteCpu = null
        remoteMemoryUsed = null
        remoteMemoryTotal = null
      }
      return
    }
    // 结果到达后目标可能已变（切本地、换主机、断连）：丢弃。
    // 同主机换了已连接的页签仍算同一台机器，可以接受。
    if (target?.kind !== 'ssh' || target.hostId !== hostId || target.sessionId === null) return

    const stdout = stdoutOf(result)
    if (stdout === null) {
      remoteCpu = null
      remoteMemoryUsed = null
      remoteMemoryTotal = null
      return
    }

    const stat = parseProcStat(stdout)
    if (stat === null) {
      remoteCpu = null
    } else {
      remoteCpu = remotePreviousCpu ? cpuPercent(remotePreviousCpu, [stat]) : null
      remotePreviousCpu = [stat]
    }

    const meminfo = parseProcMeminfo(stdout)
    const reading = meminfo === null ? null : readMemory(meminfo)
    remoteMemoryUsed = reading ? reading.used : null
    remoteMemoryTotal = reading ? reading.total : null
  }

  const runProbe = (sessionId: string, hostId: string): Promise<void> => {
    const startedAt = now()
    lastProbeAt = startedAt
    probeInFlight = (async () => {
      let ok: boolean
      try {
        await withTimeout(exec(sessionId, PROBE_COMMAND, probeTimeoutMs), probeTimeoutMs)
        ok = true
      } catch {
        // 超时、通道错误、会话已关闭：只让网络项显示 —。
        ok = false
      }
      // 探测期间目标可能已切换：旧会话的结果不能记到新会话头上，目标变化也顺带清空了 rtt。
      const current = syncTarget()
      if (current.kind !== 'ssh' || current.hostId !== hostId || current.sessionId !== sessionId) return
      rtt = ok ? Math.max(0, Math.round(now() - startedAt)) : null
    })().finally(() => {
      probeInFlight = null
    })
    return probeInFlight
  }

  const probeIfDue = (): Promise<void> => {
    const current = syncTarget()
    if (current.kind !== 'ssh' || current.sessionId === null) return Promise.resolve()
    if (probeInFlight) return probeInFlight
    if (lastProbeAt !== null && now() - lastProbeAt < probeIntervalMs) return Promise.resolve()
    return runProbe(current.sessionId, current.hostId)
  }

  const probeCycle = async (): Promise<void> => {
    await probeIfDue()
    emitIfChanged()
  }

  const setTarget = (next: MetricsTarget): void => {
    if (target !== undefined && sameTarget(target, next)) return
    applyTarget(next)
    emitIfChanged()
  }

  const tick = (): Promise<void> => {
    if (tickInFlight) return tickInFlight
    tickInFlight = (async () => {
      const current = syncTarget()
      sampleLocal()
      if (current.kind === 'ssh' && current.sessionId !== null) {
        await sampleRemote(current.sessionId, current.hostId)
      }
      emitIfChanged()
      await probeIfDue()
      emitIfChanged()
    })().finally(() => {
      tickInFlight = null
    })
    return tickInFlight
  }

  const start = (): void => {
    if (sampleTimer !== null) return
    // 立即采一轮，避免首屏长时间停在占位；之后 CPU/内存按 intervalMs、探测按 probeIntervalMs 各自到点。
    void tick()
    sampleTimer = setInterval(() => {
      void tick()
    }, intervalMs)
    sampleTimer.unref?.()
    probeTimer = setInterval(() => {
      void probeCycle()
    }, probeIntervalMs)
    probeTimer.unref?.()
  }

  const stop = (): void => {
    if (sampleTimer !== null) clearInterval(sampleTimer)
    if (probeTimer !== null) clearInterval(probeTimer)
    sampleTimer = null
    probeTimer = null
  }

  return { tick, start, stop, setTarget }
}
