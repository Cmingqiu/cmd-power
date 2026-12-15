import { cpus, freemem, totalmem } from 'node:os'
import { EMPTY_METRICS, levelOf, type SystemMetrics } from '../../shared/metrics'

/** 单核累计 CPU 时间，与 os.cpus()[i].times 同构；主进程按整机合计差分。 */
export type CpuTimes = { user: number; nice: number; sys: number; idle: number; irq: number }

/** 整机内存快照（字节）。 */
export type MemoryReading = { total: number; free: number }

export type MetricsExec = (sessionId: string, command: string, timeoutMs: number) => Promise<unknown>

export type MetricsOptions = {
  /** 推送展示口径的指标；只在展示值变化时调用。 */
  send: (metrics: SystemMetrics) => void
  /** 当前活动会话；本地会话与无会话返回 null（不探测网络）。需与 setTarget 指向同一目标。 */
  getTarget: () => string | null
  /** 应用内默认由接线层注入 sessions.exec；单测注入假实现。 */
  exec: MetricsExec
  now?: () => number
  cpuSnapshot?: () => readonly CpuTimes[]
  memorySnapshot?: () => MemoryReading
  intervalMs?: number
  probeIntervalMs?: number
  probeTimeoutMs?: number
}

export type MetricsSampler = {
  /** 立即采样一轮（CPU/内存 + 到期的 RTT 探测）；可手动 await，重入时复用进行中的那一轮。 */
  tick: () => Promise<void>
  start: () => void
  stop: () => void
  /**
   * 渲染层切换活动会话时调用：目标变化时立即清空旧 RTT 并重置探测节拍，只按当前快照推送；
   * 不采样 CPU/内存、不发起探测（避免额外开销，也避免测试注入被真实采样覆盖）。
   * 调用方需同步 getTarget 的返回值（ipc 的 handler 先更新目标状态再调用本方法）。
   */
  setTarget: (sessionId: string | null) => void
}

const DEFAULT_INTERVAL_MS = 2000
const DEFAULT_PROBE_INTERVAL_MS = 5000
const DEFAULT_PROBE_TIMEOUT_MS = 1500
const PROBE_COMMAND = 'echo'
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

/** CPU/内存按展示精度（已是整数量化值）变化即推送；RTT 走迟滞规则。 */
function shouldEmit(current: SystemMetrics, previous: SystemMetrics): boolean {
  if (current.cpu !== previous.cpu) return true
  if (current.memoryUsed !== previous.memoryUsed || current.memoryTotal !== previous.memoryTotal) return true
  return rttNeedsPush(current.rtt, previous.rtt)
}

/**
 * 系统指标采样器：2s 整机 CPU/内存，5s 对活动 SSH 会话做一次轻量 exec 往返计时。
 * 对外只推送展示精度下的值（CPU 整数、内存 0.1GB、RTT 整数毫秒）：CPU/内存按展示精度变化推送，
 * RTT 与上次推送值相差 ≥5ms、null↔值或跨阈值级别才推送；网络探测失败只让 rtt 变回 null。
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

  let cpu: number | null = null
  let memoryUsed: number | null = null
  let memoryTotal: number | null = null
  let rtt: number | null = null
  let previousCpu: CpuTimes[] | null = null
  /** undefined 表示还没看过目标；null 表示已确认无目标（本地会话/无会话）。 */
  let lastTarget: string | null | undefined
  let lastProbeAt: number | null = null
  /** 初始视为已推送全 null 快照：首轮若仍全 null（读不到任何指标）不产生无意义推送。 */
  let lastSent: SystemMetrics = { ...EMPTY_METRICS }
  let tickInFlight: Promise<void> | null = null
  let probeInFlight: Promise<void> | null = null
  let sampleTimer: ReturnType<typeof setInterval> | null = null
  let probeTimer: ReturnType<typeof setInterval> | null = null

  const snapshot = (): SystemMetrics => ({ cpu, memoryUsed, memoryTotal, rtt })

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

  /** 目标变化时旧会话的 RTT 不再可信：立即清空，并让下一轮探测马上执行。 */
  const syncTarget = (): string | null => {
    const target = getTarget()
    if (target !== lastTarget) {
      lastTarget = target
      rtt = null
      lastProbeAt = null
    }
    return target
  }

  const sample = (): void => {
    try {
      const next = cpuSnapshot().map((times) => ({ ...times }))
      cpu = previousCpu ? cpuPercent(previousCpu, next) : null
      previousCpu = next
    } catch {
      cpu = null
    }
    try {
      const reading = readMemory(memorySnapshot())
      memoryUsed = reading ? reading.used : null
      memoryTotal = reading ? reading.total : null
    } catch {
      memoryUsed = null
      memoryTotal = null
    }
  }

  const runProbe = (sessionId: string): Promise<void> => {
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
      if (current !== sessionId) return
      rtt = ok ? Math.max(0, Math.round(now() - startedAt)) : null
    })().finally(() => {
      probeInFlight = null
    })
    return probeInFlight
  }

  const probeIfDue = (): Promise<void> => {
    const target = syncTarget()
    if (target === null) return Promise.resolve()
    if (probeInFlight) return probeInFlight
    if (lastProbeAt !== null && now() - lastProbeAt < probeIntervalMs) return Promise.resolve()
    return runProbe(target)
  }

  const probeCycle = async (): Promise<void> => {
    await probeIfDue()
    emitIfChanged()
  }

  const setTarget = (sessionId: string | null): void => {
    if (sessionId === lastTarget) return
    lastTarget = sessionId
    rtt = null
    lastProbeAt = null
    emitIfChanged()
  }

  const tick = (): Promise<void> => {
    if (tickInFlight) return tickInFlight
    tickInFlight = (async () => {
      syncTarget()
      sample()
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
