import { afterEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../../src/shared/ipc'
import { formatMetric, levelOf, type MetricsTarget, type SystemMetrics } from '../../src/shared/metrics'
import {
  createMetrics,
  parseProcMeminfo,
  parseProcStat,
  REMOTE_METRICS_COMMAND,
  type CpuTimes,
} from '../../src/main/metrics'

const GIB = 1024 ** 3

/** 记下 ipcMain.handle 的注册表，供接线测试直接调用 handler；其余 electron 能力在注册期用不到。 */
const electronMock = vi.hoisted(() => {
  type Handler = (event: unknown, ...args: unknown[]) => unknown
  const handlers = new Map<string, Handler>()
  return {
    handlers,
    ipcMain: {
      handle: (channel: string, handler: Handler): void => {
        handlers.set(channel, handler)
      },
    },
    app: { getPath: () => 'C:/tmp/cmdpower-metrics-test', getVersion: () => '0.1.0' },
    clipboard: {},
    dialog: {},
    MessageChannelMain: class {},
  }
})

vi.mock('electron', () => ({
  ipcMain: electronMock.ipcMain,
  app: electronMock.app,
  clipboard: electronMock.clipboard,
  dialog: electronMock.dialog,
  MessageChannelMain: electronMock.MessageChannelMain,
}))

import { registerIpc } from '../../src/main/ipc'

const cpuTimes = (user: number, idle: number): CpuTimes => ({ user, nice: 0, sys: 0, idle, irq: 0 })

/** 整机内存快照：模拟 16GB 机器上已用 usedGb，字节口径。 */
const memory = (usedGb: number) => () => ({ total: 16 * GIB, free: (16 - usedGb) * GIB })

const LOCAL: MetricsTarget = { kind: 'local' }
const ssh = (sessionId: string | null, hostId = 'host-1'): MetricsTarget => ({ kind: 'ssh', hostId, sessionId })
const localSource = { kind: 'local' } as const
const sshSource = (hostId = 'host-1') => ({ kind: 'ssh', hostId }) as const

/**
 * 远端 Linux `/proc/stat` + `/proc/meminfo` 的固定样例。
 * sample 每加 1，user 与 idle 各加 100ms → 相邻快照差分为 50%。
 * MemTotal 16 GiB、MemAvailable 12 GiB（MemFree 故意不同，用来证明已用取 total − available）。
 */
const proc = (sample: number): string =>
  [
    `cpu  ${sample * 100} 0 0 ${sample * 100} 0 0 0 0 0 0`,
    'cpu0 0 0 0 0 0 0 0 0 0 0',
    'intr 1',
    'MemTotal:       16777216 kB',
    'MemFree:        14680064 kB',
    'MemAvailable:   12582912 kB',
  ].join('\n')

const commandCalls = (exec: ReturnType<typeof vi.fn>, command: string): unknown[][] =>
  (exec.mock.calls as unknown[][]).filter((call) => call[1] === command)

function sentMetrics(send: ReturnType<typeof vi.fn>): SystemMetrics[] {
  return send.mock.calls.map((call) => call[0] as SystemMetrics)
}

afterEach(() => {
  vi.useRealTimers()
})

describe('阈值与格式化（shared/metrics）', () => {
  it('network：49 正常、50 警告、150 警告、151 异常', () => {
    expect(levelOf('network', 49)).toBe('ok')
    expect(levelOf('network', 50)).toBe('warn')
    expect(levelOf('network', 150)).toBe('warn')
    expect(levelOf('network', 151)).toBe('danger')
  })

  it('cpu：69 正常、70 警告、90 警告、91 异常', () => {
    expect(levelOf('cpu', 69)).toBe('ok')
    expect(levelOf('cpu', 70)).toBe('warn')
    expect(levelOf('cpu', 90)).toBe('warn')
    expect(levelOf('cpu', 91)).toBe('danger')
  })

  it('memory：74 正常、75 警告、90 警告、91 异常', () => {
    expect(levelOf('memory', 74)).toBe('ok')
    expect(levelOf('memory', 75)).toBe('warn')
    expect(levelOf('memory', 90)).toBe('warn')
    expect(levelOf('memory', 91)).toBe('danger')
  })

  it('格式化：4.8 / 16 GB、—、24 ms、75%', () => {
    expect(formatMetric('memory', 4.8, 16)).toBe('4.8 / 16 GB')
    expect(formatMetric('network', 24)).toBe('24 ms')
    expect(formatMetric('cpu', 75)).toBe('75%')
    expect(formatMetric('network', null)).toBe('—')
    expect(formatMetric('cpu', null)).toBe('—')
    expect(formatMetric('memory', null, 16)).toBe('—')
    expect(formatMetric('memory', 4.8, null)).toBe('—')
  })
})

describe('远端 /proc 解析', () => {
  it('解析汇总 cpu 行：user/nice/sys 原样，iowait 归 idle，softirq/steal 归非空闲，guest 不重复加', () => {
    // user 100, nice 2, sys 50, idle 1000, iowait 10, irq 5, softirq 2, steal 3, guest 7, guest_nice 8
    expect(parseProcStat('cpu  100 2 50 1000 10 5 2 3 7 8\ncpu0 1 2 3 4 5 6 7 8 9 10\nintr 1')).toEqual({
      user: 100,
      nice: 2,
      sys: 50,
      idle: 1010,
      irq: 10,
    })
  })

  it('老内核缺少可选字段时按 0 处理', () => {
    expect(parseProcStat('cpu 10 0 5 1000')).toEqual({ user: 10, nice: 0, sys: 5, idle: 1000, irq: 0 })
  })

  it('没有汇总行或字段非法返回 null', () => {
    expect(parseProcStat('intr 1\nctxt 2')).toBeNull()
    expect(parseProcStat('cpu 1 2 3')).toBeNull()
    expect(parseProcStat('cpu x 2 3 4')).toBeNull()
    expect(parseProcStat('cpu 1 2 3 -4')).toBeNull()
    expect(parseProcStat('cpu0 1 2 3 4')).toBeNull()
  })

  it('内存取 MemTotal 与 MemAvailable（不取 MemFree），换算成字节', () => {
    expect(parseProcMeminfo(proc(1))).toEqual({ total: 16 * GIB, free: 12 * GIB })
  })

  it('缺 MemAvailable / MemTotal 或数值非法返回 null', () => {
    expect(parseProcMeminfo('MemTotal: 16777216 kB\nMemFree: 1024 kB')).toBeNull()
    expect(parseProcMeminfo('MemAvailable: 12582912 kB')).toBeNull()
    expect(parseProcMeminfo('MemTotal: abc kB\nMemAvailable: 12582912 kB')).toBeNull()
  })
})

describe('createMetrics 采样器', () => {
  it('本地目标：CPU 首轮无基线为 null、次轮按累计值差分；不调用 exec', async () => {
    let times = [cpuTimes(100, 100), cpuTimes(0, 100)]
    const send = vi.fn()
    const exec = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => LOCAL,
      exec,
      cpuSnapshot: () => times,
      memorySnapshot: memory(4.8),
    })

    await sampler.tick()
    expect(sentMetrics(send)[0]).toEqual({
      source: localSource,
      cpu: null,
      memoryUsed: 4.8,
      memoryTotal: 16,
      rtt: null,
    })

    // 两个核各增加 100ms 总时间：核 1 全忙（user +100）、核 2 全闲（idle +100）→ 整机 50%。
    times = [cpuTimes(200, 100), cpuTimes(0, 200)]
    await sampler.tick()
    expect(sentMetrics(send).at(-1)?.cpu).toBe(50)
    expect(sentMetrics(send).at(-1)?.source).toEqual(localSource)
    expect(exec).not.toHaveBeenCalled()
  })

  it('本地内存按 GB 保留一位小数（used = total - free）', async () => {
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => LOCAL,
      exec: vi.fn(),
      cpuSnapshot: () => [cpuTimes(0, 0)],
      memorySnapshot: memory(4.86),
    })

    await sampler.tick()
    expect(sentMetrics(send)[0]).toMatchObject({ source: localSource, memoryUsed: 4.9, memoryTotal: 16 })
  })

  it('SSH 目标：同一轮读远端 /proc 并探测 echo；显示远端值而不是本机值', async () => {
    let clock = 1000
    let remoteSamples = 0
    const exec = vi.fn(async (sessionId: string, command: string) => {
      if (command === REMOTE_METRICS_COMMAND) {
        remoteSamples += 1
        return { code: 0, stdout: proc(remoteSamples) }
      }
      clock += 24.4
      return { code: 0, stdout: '' }
    })
    const send = vi.fn()
    // 本机若被误用会显示 100% / 4.8GB；远端是 50% / 4.0GB。
    let localCalls = 0
    const localSnapshots: CpuTimes[][] = [[cpuTimes(0, 0)], [cpuTimes(100, 0)]]
    const sampler = createMetrics({
      send,
      getTarget: () => ssh('ssh-1'),
      exec,
      now: () => clock,
      cpuSnapshot: () => localSnapshots[Math.min(localCalls++, 1)]!,
      memorySnapshot: memory(4.8),
    })

    await sampler.tick()
    expect(exec).toHaveBeenCalledWith('ssh-1', REMOTE_METRICS_COMMAND, 1500)
    expect(exec).toHaveBeenCalledWith('ssh-1', 'echo', 1500)
    const first = sentMetrics(send).at(-1)!
    expect(first.source).toEqual(sshSource())
    expect(first.cpu).toBeNull() // 远端首份快照只是基线
    expect(first.memoryUsed).toBe(4)
    expect(first.memoryTotal).toBe(16)
    expect(first.rtt).toBe(24)

    await sampler.tick()
    const second = sentMetrics(send).at(-1)!
    expect(second.cpu).toBe(50)
    expect(second.memoryUsed).toBe(4)
    expect(second.rtt).toBe(24)
    expect(commandCalls(exec, REMOTE_METRICS_COMMAND)).toHaveLength(2)
  })

  it('切到 SSH 目标：setTarget 立即清空本机读数且不采样；首轮只有内存，第二轮出 CPU', async () => {
    let target: MetricsTarget = LOCAL
    let clock = 0
    let remoteSamples = 0
    const exec = vi.fn(async (sessionId: string, command: string) => {
      if (command === REMOTE_METRICS_COMMAND) {
        remoteSamples += 1
        return { code: 0, stdout: proc(remoteSamples) }
      }
      clock += 24.4
      return { code: 0, stdout: '' }
    })
    let localCalls = 0
    const cpuSnapshot = vi.fn(() => (localCalls++ === 0 ? [cpuTimes(0, 0)] : [cpuTimes(100, 0)]))
    const memorySnapshot = vi.fn(memory(4.8))
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => target,
      exec,
      now: () => clock,
      cpuSnapshot,
      memorySnapshot,
    })

    await sampler.tick()
    await sampler.tick()
    expect(sentMetrics(send).at(-1)).toMatchObject({ source: localSource, cpu: 100, memoryUsed: 4.8 })
    const beforeSwitch = { send: sentMetrics(send).length, cpu: cpuSnapshot.mock.calls.length, exec: exec.mock.calls.length }

    target = ssh('ssh-1')
    sampler.setTarget(target)
    expect(sentMetrics(send)).toHaveLength(beforeSwitch.send + 1)
    expect(sentMetrics(send).at(-1)).toEqual({
      source: sshSource(),
      cpu: null,
      memoryUsed: null,
      memoryTotal: null,
      rtt: null,
    })
    expect(cpuSnapshot).toHaveBeenCalledTimes(beforeSwitch.cpu)
    expect(exec).toHaveBeenCalledTimes(beforeSwitch.exec)

    await sampler.tick()
    expect(sentMetrics(send).at(-1)).toEqual({
      source: sshSource(),
      cpu: null,
      memoryUsed: 4,
      memoryTotal: 16,
      rtt: 24,
    })
    await sampler.tick()
    expect(sentMetrics(send).at(-1)).toMatchObject({ source: sshSource(), cpu: 50, memoryUsed: 4, rtt: 24 })
  })

  it('同一主机切换 SSH 页签：CPU/内存连续不清空，RTT 清空并在新会话重探', async () => {
    let target: MetricsTarget = ssh('s1', 'h1')
    let clock = 0
    let remoteSamples = 0
    const exec = vi.fn(async (sessionId: string, command: string) => {
      if (command === REMOTE_METRICS_COMMAND) {
        remoteSamples += 1
        return { code: 0, stdout: proc(remoteSamples) }
      }
      clock += 24.4
      return { code: 0, stdout: '' }
    })
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => target,
      exec,
      now: () => clock,
      cpuSnapshot: () => [cpuTimes(0, 0)],
      memorySnapshot: memory(4.8),
    })

    await sampler.tick()
    await sampler.tick()
    expect(sentMetrics(send).at(-1)).toMatchObject({ cpu: 50, memoryUsed: 4, rtt: 24 })
    const beforeSwitch = sentMetrics(send).length
    const execBeforeSwitch = exec.mock.calls.length

    target = ssh('s2', 'h1')
    sampler.setTarget(target)
    expect(sentMetrics(send)).toHaveLength(beforeSwitch + 1)
    const switched = sentMetrics(send).at(-1)!
    expect(switched).toEqual({
      source: sshSource('h1'),
      cpu: 50,
      memoryUsed: 4,
      memoryTotal: 16,
      rtt: null,
    })
    expect(exec).toHaveBeenCalledTimes(execBeforeSwitch) // setTarget 本身不采样、不探测

    await sampler.tick()
    expect(commandCalls(exec, REMOTE_METRICS_COMMAND).at(-1)?.[0]).toBe('s2')
    expect(commandCalls(exec, 'echo').at(-1)?.[0]).toBe('s2')
    expect(sentMetrics(send).at(-1)).toMatchObject({ source: sshSource('h1'), cpu: 50, memoryUsed: 4, rtt: 24 })
  })

  it('切到另一台 SSH 主机：立即清空为 null，新主机重新建 CPU 基线', async () => {
    let target: MetricsTarget = ssh('s1', 'h1')
    let clock = 0
    let remoteSamples = 0
    const exec = vi.fn(async (sessionId: string, command: string) => {
      if (command === REMOTE_METRICS_COMMAND) {
        remoteSamples += 1
        return { code: 0, stdout: proc(remoteSamples) }
      }
      clock += 24.4
      return { code: 0, stdout: '' }
    })
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => target,
      exec,
      now: () => clock,
      cpuSnapshot: () => [cpuTimes(0, 0)],
      memorySnapshot: memory(4.8),
    })

    await sampler.tick()
    await sampler.tick()
    expect(sentMetrics(send).at(-1)).toMatchObject({ source: sshSource('h1'), cpu: 50, memoryUsed: 4 })

    target = ssh('s2', 'h2')
    sampler.setTarget(target)
    expect(sentMetrics(send).at(-1)).toEqual({
      source: sshSource('h2'),
      cpu: null,
      memoryUsed: null,
      memoryTotal: null,
      rtt: null,
    })

    await sampler.tick()
    // 快照流继续前进，但因为是新主机，首轮仍必须为 null（重新建基线）。
    expect(sentMetrics(send).at(-1)).toMatchObject({ source: sshSource('h2'), cpu: null, memoryUsed: 4, rtt: 24 })
    await sampler.tick()
    expect(sentMetrics(send).at(-1)).toMatchObject({ source: sshSource('h2'), cpu: 50, memoryUsed: 4 })
  })

  it('同一主机断连显示 — 且停止远端采样；重连后重新建基线', async () => {
    let target: MetricsTarget = ssh('s1', 'h1')
    let clock = 0
    let remoteSamples = 0
    const exec = vi.fn(async (sessionId: string, command: string) => {
      if (command === REMOTE_METRICS_COMMAND) {
        remoteSamples += 1
        return { code: 0, stdout: proc(remoteSamples) }
      }
      clock += 24.4
      return { code: 0, stdout: '' }
    })
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => target,
      exec,
      now: () => clock,
      cpuSnapshot: () => [cpuTimes(0, 0)],
      memorySnapshot: memory(4.8),
    })

    await sampler.tick()
    await sampler.tick()
    expect(sentMetrics(send).at(-1)).toMatchObject({ source: sshSource('h1'), cpu: 50, memoryUsed: 4, rtt: 24 })
    const execCount = exec.mock.calls.length

    target = ssh(null, 'h1')
    sampler.setTarget(target)
    expect(sentMetrics(send).at(-1)).toEqual({
      source: sshSource('h1'),
      cpu: null,
      memoryUsed: null,
      memoryTotal: null,
      rtt: null,
    })
    await sampler.tick()
    expect(exec).toHaveBeenCalledTimes(execCount) // 未连接：不探测 RTT，也不读 /proc
    expect(sentMetrics(send).at(-1)).toMatchObject({ cpu: null, memoryUsed: null, rtt: null })

    target = ssh('s1-reconnected', 'h1')
    sampler.setTarget(target)
    await sampler.tick()
    expect(sentMetrics(send).at(-1)).toMatchObject({
      source: sshSource('h1'),
      cpu: null,
      memoryUsed: 4,
      memoryTotal: 16,
      rtt: 24,
    })
    await sampler.tick()
    expect(sentMetrics(send).at(-1)).toMatchObject({ source: sshSource('h1'), cpu: 50 })
  })

  it('setTarget 全 null 时也会推送 source 变化，但不采样、不探测', () => {
    const send = vi.fn()
    const exec = vi.fn()
    const cpuSnapshot = vi.fn(() => [cpuTimes(0, 0)])
    const memorySnapshot = vi.fn(memory(4.8))
    const sampler = createMetrics({
      send,
      getTarget: () => LOCAL,
      exec,
      cpuSnapshot,
      memorySnapshot,
    })

    sampler.setTarget(ssh('ssh-1'))
    expect(sentMetrics(send)).toEqual([
      { source: sshSource(), cpu: null, memoryUsed: null, memoryTotal: null, rtt: null },
    ])
    expect(exec).not.toHaveBeenCalled()
    expect(cpuSnapshot).not.toHaveBeenCalled()
    expect(memorySnapshot).not.toHaveBeenCalled()

    // 目标未变化：不重复推送。
    sampler.setTarget(ssh('ssh-1'))
    expect(sentMetrics(send)).toHaveLength(1)
  })

  it('远端 exec 失败只让 CPU/内存为 null，RTT 与后续重试照常', async () => {
    let clock = 0
    let healthy = false
    let remoteSamples = 0
    const exec = vi.fn(async (sessionId: string, command: string) => {
      if (command === REMOTE_METRICS_COMMAND) {
        if (!healthy) throw new Error('E_NO_EXEC')
        remoteSamples += 1
        return { code: 0, stdout: proc(remoteSamples) }
      }
      clock += 12
      return { code: 0, stdout: '' }
    })
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => ssh('ssh-1'),
      exec,
      now: () => clock,
      cpuSnapshot: () => [cpuTimes(0, 0)],
      memorySnapshot: memory(4.8),
    })

    await sampler.tick()
    expect(sentMetrics(send).at(-1)).toMatchObject({
      source: sshSource(),
      cpu: null,
      memoryUsed: null,
      memoryTotal: null,
      rtt: 12,
    })

    healthy = true
    await sampler.tick()
    expect(sentMetrics(send).at(-1)).toMatchObject({
      source: sshSource(),
      cpu: null, // 恢复后的第一份可用快照只是基线
      memoryUsed: 4,
      memoryTotal: 16,
    })
    await sampler.tick()
    expect(sentMetrics(send).at(-1)).toMatchObject({ source: sshSource(), cpu: 50, memoryUsed: 4, rtt: 12 })
  })

  it('远端单项缺失只影响该项；恢复后按上一份成功 CPU 快照继续', async () => {
    let clock = 0
    let stdout = proc(1)
    const exec = vi.fn(async (sessionId: string, command: string) => {
      if (command === REMOTE_METRICS_COMMAND) return { code: 0, stdout }
      clock += 24.4
      return { code: 0, stdout: '' }
    })
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => ssh('ssh-1'),
      exec,
      now: () => clock,
      cpuSnapshot: () => [cpuTimes(0, 0)],
      memorySnapshot: memory(4.8),
    })

    await sampler.tick()
    stdout = proc(2)
    await sampler.tick()
    expect(sentMetrics(send).at(-1)).toMatchObject({ cpu: 50, memoryUsed: 4, memoryTotal: 16 })

    stdout = `cpu  300 0 0 300 0 0 0 0 0 0\n` // 只有 stat，没有 meminfo
    await sampler.tick()
    expect(sentMetrics(send).at(-1)).toMatchObject({ cpu: 50, memoryUsed: null, memoryTotal: null })

    stdout = `MemTotal: 16777216 kB\nMemAvailable: 12582912 kB\n` // 只有 meminfo
    await sampler.tick()
    expect(sentMetrics(send).at(-1)).toMatchObject({ cpu: null, memoryUsed: 4, memoryTotal: 16 })

    stdout = proc(4) // 恢复完整输出：沿用 300 那份 CPU 快照继续差分
    await sampler.tick()
    expect(sentMetrics(send).at(-1)).toMatchObject({ cpu: 50, memoryUsed: 4, memoryTotal: 16 })
  })

  it('远端采样超时降级为 —，下一轮仍会重试', async () => {
    let pendingRemote: Promise<unknown> | null = null
    const exec = vi.fn((sessionId: string, command: string) => {
      if (command === REMOTE_METRICS_COMMAND) {
        pendingRemote = new Promise<never>(() => {})
        return pendingRemote
      }
      return Promise.resolve({ code: 0, stdout: '' })
    })
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => ssh('ssh-1'),
      exec,
      probeTimeoutMs: 20,
      probeIntervalMs: 0,
      cpuSnapshot: () => [cpuTimes(0, 0)],
      memorySnapshot: memory(4.8),
    })

    await sampler.tick()
    expect(commandCalls(exec, REMOTE_METRICS_COMMAND)).toHaveLength(1)
    expect(sentMetrics(send).at(-1)).toMatchObject({ source: sshSource(), cpu: null, memoryUsed: null })

    // 第一次探测超时后，下一轮仍重新发起（不会永久停在单飞状态）。
    await sampler.tick()
    expect(commandCalls(exec, REMOTE_METRICS_COMMAND)).toHaveLength(2)
    expect(pendingRemote).not.toBeNull()
  })

  it('远端结果到达前已切到本地：过期结果被丢弃，不覆盖本机值', async () => {
    let target: MetricsTarget = ssh('s1', 'h1')
    let release!: (value: unknown) => void
    const gate = new Promise<unknown>((resolve) => {
      release = resolve
    })
    const exec = vi.fn((sessionId: string, command: string) => {
      if (command === REMOTE_METRICS_COMMAND) return gate
      return Promise.resolve({ code: 0, stdout: '' })
    })
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => target,
      exec,
      cpuSnapshot: () => [cpuTimes(0, 0)],
      memorySnapshot: memory(4.8),
    })

    const pending = sampler.tick()
    await Promise.resolve()
    await Promise.resolve()
    expect(commandCalls(exec, REMOTE_METRICS_COMMAND)).toHaveLength(1)

    target = LOCAL
    sampler.setTarget(LOCAL)
    const afterSwitch = sentMetrics(send).length
    expect(sentMetrics(send).at(-1)).toMatchObject({ source: localSource, memoryUsed: 4.8 })

    release({ code: 0, stdout: proc(1) })
    await pending

    const later = sentMetrics(send).slice(afterSwitch)
    expect(later.every((metrics) => metrics.source.kind === 'local')).toBe(true)
    expect(later.every((metrics) => metrics.memoryUsed !== 4)).toBe(true)
  })

  it('展示精度（CPU 整数、内存 0.1GB）未变化时不重复推送', async () => {
    let times = [cpuTimes(0, 0)]
    let used = 4.8
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => LOCAL,
      exec: vi.fn(),
      cpuSnapshot: () => times,
      memorySnapshot: () => ({ total: 16 * GIB, free: (16 - used) * GIB }),
    })

    await sampler.tick() // 首轮：cpu null、内存 4.8
    expect(sentMetrics(send)).toHaveLength(1)

    times = [cpuTimes(100, 100)] // 50%
    await sampler.tick()
    expect(sentMetrics(send)).toHaveLength(2)
    expect(sentMetrics(send).at(-1)).toMatchObject({ cpu: 50, memoryUsed: 4.8 })

    // 原始值 CPU 50.4%（仍显示 50%）、已用 4.84GB（仍显示 4.8）→ 不推送。
    times = [cpuTimes(150.4, 149.6)]
    used = 4.84
    await sampler.tick()
    expect(sentMetrics(send)).toHaveLength(2)

    // 跨过展示精度：CPU 60%、内存 4.9GB → 推送。
    times = [cpuTimes(210.4, 189.6)]
    used = 4.86
    await sampler.tick()
    expect(sentMetrics(send)).toHaveLength(3)
    expect(sentMetrics(send).at(-1)).toMatchObject({ cpu: 60, memoryUsed: 4.9 })
  })

  it('RTT 抖动 1–4ms 且级别不变时不推送，较上次推送相差 ≥5ms 才推送', async () => {
    let clock = 0
    let roundTrip = 24.4
    let remoteSamples = 0
    const exec = vi.fn(async (sessionId: string, command: string) => {
      if (command === REMOTE_METRICS_COMMAND) {
        remoteSamples += 1
        return { code: 0, stdout: proc(remoteSamples) }
      }
      clock += roundTrip
      return { code: 0, stdout: '' }
    })
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => ssh('ssh-1'),
      exec,
      now: () => clock,
      probeIntervalMs: 0,
      cpuSnapshot: () => [cpuTimes(0, 0)],
      memorySnapshot: memory(4.8),
    })

    await sampler.tick() // 远端首轮：cpu null，rtt 24
    await sampler.tick() // 远端第二轮：cpu 50
    expect(sentMetrics(send).at(-1)).toMatchObject({ cpu: 50, rtt: 24 })
    const baseline = sentMetrics(send).length

    // 25/27/28ms：较上次推送 24 分别差 1/3/4ms，级别仍 ok → 都不推送。
    for (const roundTripMs of [25.4, 27.4, 28.4]) {
      roundTrip = roundTripMs
      await sampler.tick()
      expect(sentMetrics(send)).toHaveLength(baseline)
    }

    roundTrip = 29.4 // 29ms，较上次推送 24 差 5ms → 推送
    await sampler.tick()
    expect(sentMetrics(send)).toHaveLength(baseline + 1)
    expect(sentMetrics(send).at(-1)?.rtt).toBe(29)
  })

  it('RTT 跨阈值级别时即使 <5ms 也推送（48→51）', async () => {
    let clock = 0
    let roundTrip = 48.2
    let remoteSamples = 0
    const exec = vi.fn(async (sessionId: string, command: string) => {
      if (command === REMOTE_METRICS_COMMAND) {
        remoteSamples += 1
        return { code: 0, stdout: proc(remoteSamples) }
      }
      clock += roundTrip
      return { code: 0, stdout: '' }
    })
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => ssh('ssh-1'),
      exec,
      now: () => clock,
      probeIntervalMs: 0,
      cpuSnapshot: () => [cpuTimes(0, 0)],
      memorySnapshot: memory(4.8),
    })

    await sampler.tick()
    await sampler.tick()
    expect(sentMetrics(send).at(-1)?.rtt).toBe(48)
    expect(levelOf('network', 48)).toBe('ok')
    const baseline = sentMetrics(send).length

    roundTrip = 51.2 // 51ms：较 48 仅差 3ms，但 ok → warn → 推送
    await sampler.tick()
    expect(levelOf('network', 51)).toBe('warn')
    expect(sentMetrics(send)).toHaveLength(baseline + 1)
    expect(sentMetrics(send).at(-1)?.rtt).toBe(51)
  })

  it('RTT 从 null 变为值、以及从值回落到 null 都推送', async () => {
    let target: MetricsTarget = LOCAL
    let clock = 0
    let remoteSamples = 0
    let fail = false
    const exec = vi.fn(async (sessionId: string, command: string) => {
      if (command === REMOTE_METRICS_COMMAND) {
        remoteSamples += 1
        return { code: 0, stdout: proc(remoteSamples) }
      }
      if (fail) throw new Error('E_NO_EXEC')
      clock += 24.4
      return { code: 0, stdout: '' }
    })
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => target,
      exec,
      now: () => clock,
      probeIntervalMs: 0,
      cpuSnapshot: () => [cpuTimes(0, 0)],
      memorySnapshot: memory(4.8),
    })

    await sampler.tick() // 本地：rtt null
    expect(exec).not.toHaveBeenCalled()
    const baseline = sentMetrics(send).length
    expect(sentMetrics(send).at(-1)?.rtt).toBeNull()

    target = ssh('ssh-1')
    sampler.setTarget(target) // 清空并换来源
    const afterSwitch = sentMetrics(send).length
    expect(afterSwitch).toBeGreaterThan(baseline)

    await sampler.tick() // null → 24ms
    expect(sentMetrics(send).at(-1)).toMatchObject({ rtt: 24, source: sshSource() })

    fail = true
    await sampler.tick() // 24ms → null
    expect(sentMetrics(send).at(-1)?.rtt).toBeNull()
    expect(sentMetrics(send).at(-1)?.cpu).toBe(50) // CPU 仍照常刷新
  })

  it('tick 防重入：上一轮未结束时再次 tick 不重复采样、不重复发远端命令', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const exec = vi.fn(async (sessionId: string, command: string) => {
      if (command === REMOTE_METRICS_COMMAND) {
        await gate
        return { code: 0, stdout: proc(1) }
      }
      return { code: 0, stdout: '' }
    })
    const cpuSnapshot = vi.fn(() => [cpuTimes(0, 0)])
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => ssh('ssh-1'),
      exec,
      cpuSnapshot,
      memorySnapshot: memory(4.8),
    })

    const first = sampler.tick()
    const second = sampler.tick()
    expect(cpuSnapshot).toHaveBeenCalledTimes(1)
    expect(commandCalls(exec, REMOTE_METRICS_COMMAND)).toHaveLength(1)
    expect(commandCalls(exec, 'echo')).toHaveLength(0)

    release()
    await Promise.all([first, second])
    expect(cpuSnapshot).toHaveBeenCalledTimes(1)
    expect(commandCalls(exec, REMOTE_METRICS_COMMAND)).toHaveLength(1)
    expect(commandCalls(exec, 'echo')).toHaveLength(1)
  })

  it('单飞：RTT 探测未返回时到点的探测不叠加', async () => {
    vi.useFakeTimers()
    const exec = vi.fn((sessionId: string, command: string) =>
      command === 'echo' ? new Promise<never>(() => {}) : new Promise<never>(() => {}),
    )
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => ssh('ssh-1'),
      exec,
      intervalMs: 60_000,
      probeIntervalMs: 100,
      probeTimeoutMs: 1500,
      cpuSnapshot: () => [cpuTimes(0, 0)],
      memorySnapshot: memory(4.8),
    })

    sampler.start()
    await vi.advanceTimersByTimeAsync(0)
    // 首轮先 await 远端 /proc 采样（同样未返回），探测定时器到 100ms 才发出 echo 探测。
    expect(commandCalls(exec, 'echo')).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(100)
    expect(commandCalls(exec, 'echo')).toHaveLength(1)

    // 100ms 一次的探测定时器多次到点，但首次探测仍在途。
    await vi.advanceTimersByTimeAsync(900)
    expect(commandCalls(exec, 'echo')).toHaveLength(1)

    sampler.stop()
    await vi.advanceTimersByTimeAsync(600) // 让在途探测在 1500ms 处超时收尾
    expect(commandCalls(exec, 'echo')).toHaveLength(1)
  })

  it('start 立即采样并按 intervalMs 持续，stop 后不再采样', async () => {
    vi.useFakeTimers()
    const base = Date.now()
    const cpuSnapshot = vi.fn(() => [cpuTimes(Date.now() - base, 0)])
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => LOCAL,
      exec: vi.fn(),
      cpuSnapshot,
      memorySnapshot: memory(4.8),
      intervalMs: 2000,
    })

    sampler.start()
    expect(cpuSnapshot).toHaveBeenCalledTimes(1)
    expect(sentMetrics(send)[0]).toMatchObject({
      source: localSource,
      cpu: null,
      memoryUsed: 4.8,
      rtt: null,
    })

    await vi.advanceTimersByTimeAsync(2000)
    expect(cpuSnapshot).toHaveBeenCalledTimes(2)
    expect(sentMetrics(send).at(-1)?.cpu).toBe(100)

    sampler.stop()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(cpuSnapshot).toHaveBeenCalledTimes(2)
    expect(sentMetrics(send)).toHaveLength(2)
  })
})

describe('IPC 接线（registerIpc）', () => {
  type Handler = (event: unknown, ...args: unknown[]) => unknown
  const original = process.env['CMDPOWER_TEST_METRICS']

  afterEach(() => {
    electronMock.handlers.clear()
    if (original === undefined) delete process.env['CMDPOWER_TEST_METRICS']
    else process.env['CMDPOWER_TEST_METRICS'] = original
  })

  function makeDeps(send: (channel: string, payload: SystemMetrics) => void) {
    return {
      hosts: {} as never,
      history: {} as never,
      settings: {} as never,
      catalog: {} as never,
      knownHosts: {} as never,
      pool: {} as never,
      sessionState: {} as never,
      updates: {} as never,
      getWindow: () => ({ webContents: { send } }) as never,
    }
  }

  it('CMDPOWER_TEST_METRICS=1：不启动采样，metrics:setTarget 按判别联合校验并切换来源', () => {
    process.env['CMDPOWER_TEST_METRICS'] = '1'
    vi.useFakeTimers()
    const send = vi.fn()
    const services = registerIpc(makeDeps((channel, payload) => send(channel, payload)))
    try {
      expect(vi.getTimerCount()).toBe(0)
      const handler = electronMock.handlers.get(IPC.metricsSetTarget) as Handler | undefined
      expect(handler).toBeTypeOf('function')

      // 初始即本地来源，与渲染层初始 EMPTY_METRICS 相同 → 本地目标不推送。
      expect(handler!({}, { kind: 'local' })).toEqual({ ok: true, value: null })
      expect(send).not.toHaveBeenCalled()

      // 切到 SSH：来源变化（即便值仍全 null）→ 推送新来源的空快照。
      expect(handler!({}, { kind: 'ssh', hostId: 'host-1', sessionId: 'ssh-1' })).toEqual({ ok: true, value: null })
      expect(send).toHaveBeenCalledTimes(1)
      expect(send.mock.calls[0]![1]).toEqual({
        source: { kind: 'ssh', hostId: 'host-1' },
        cpu: null,
        memoryUsed: null,
        memoryTotal: null,
        rtt: null,
      })

      // 未连接（sessionId: null）也是合法 SSH 目标；同一 hostId/session 重复提交不重复推送。
      expect(handler!({}, { kind: 'ssh', hostId: 'host-1', sessionId: null })).toEqual({ ok: true, value: null })
      expect(send).toHaveBeenCalledTimes(1) // 来源未变、值仍全 null → 无新快照

      // 切回本地：来源变化 → 推送 local 空快照。
      expect(handler!({}, { kind: 'local' })).toEqual({ ok: true, value: null })
      expect(send).toHaveBeenCalledTimes(2)
      expect(send.mock.calls[1]![1]).toMatchObject({ source: { kind: 'local' }, cpu: null, rtt: null })

      for (const invalid of [
        { sessionId: 'ssh-1' }, // 旧形状
        { kind: 'ssh', hostId: '', sessionId: 'ssh-1' },
        { kind: 'ssh', sessionId: null },
        { kind: 'ssh', hostId: 'host-1', sessionId: 42 },
        { kind: 'local', sessionId: 'ssh-1' },
        { kind: 'remote' },
        null,
      ]) {
        const result = handler!({}, invalid) as { ok: boolean; code?: string }
        expect(result.ok).toBe(false)
        expect(result.code).toBe('E_BAD_INPUT')
      }

      // setTarget 只更新目标/清空旧值，不采样、不探测、不新增定时器。
      expect(vi.getTimerCount()).toBe(0)
      expect(send).toHaveBeenCalledTimes(2)
    } finally {
      services.dispose()
    }
  })

  it('默认启动采样并推送 metrics:update；dispose 后停止', async () => {
    delete process.env['CMDPOWER_TEST_METRICS']
    vi.useFakeTimers()
    const send = vi.fn()
    const services = registerIpc(makeDeps((channel, payload) => send(channel, payload)))

    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![0]).toBe(IPC.metricsUpdate)
    expect(send.mock.calls[0]![1]).toMatchObject({ source: localSource, cpu: null, rtt: null })
    expect(vi.getTimerCount()).toBeGreaterThan(0)

    services.dispose()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(send).toHaveBeenCalledTimes(1)
  })
})
