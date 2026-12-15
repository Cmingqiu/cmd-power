import { afterEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../../src/shared/ipc'
import { formatMetric, levelOf, type SystemMetrics } from '../../src/shared/metrics'
import { createMetrics, type CpuTimes } from '../../src/main/metrics'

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

describe('createMetrics 采样器', () => {
  it('CPU 首轮无基线为 null，次轮按累计值差分（整机多核合计）', async () => {
    let times = [cpuTimes(100, 100), cpuTimes(0, 100)]
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => null,
      exec: vi.fn(),
      cpuSnapshot: () => times,
      memorySnapshot: memory(4.8),
    })

    await sampler.tick()
    expect(sentMetrics(send)[0]).toEqual({ cpu: null, memoryUsed: 4.8, memoryTotal: 16, rtt: null })

    // 两个核各增加 100ms 总时间：核 1 全忙（user +100）、核 2 全闲（idle +100）→ 整机 50%。
    times = [cpuTimes(200, 100), cpuTimes(0, 200)]
    await sampler.tick()
    expect(sentMetrics(send).at(-1)?.cpu).toBe(50)
  })

  it('内存按 GB 保留一位小数（used = total - free）', async () => {
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => null,
      exec: vi.fn(),
      cpuSnapshot: () => [cpuTimes(0, 0)],
      memorySnapshot: memory(4.86),
    })

    await sampler.tick()
    expect(sentMetrics(send)[0]).toMatchObject({ memoryUsed: 4.9, memoryTotal: 16 })
  })

  it('无会话：rtt 为 null 且不调用 exec', async () => {
    const exec = vi.fn(async () => ({ code: 0, stdout: '' }))
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => null,
      exec,
      cpuSnapshot: () => [cpuTimes(0, 0)],
      memorySnapshot: memory(4.8),
    })

    await sampler.tick()
    expect(exec).not.toHaveBeenCalled()
    expect(sentMetrics(send)[0]).toMatchObject({ rtt: null, memoryUsed: 4.8 })
    await sampler.tick()
    expect(exec).not.toHaveBeenCalled()
  })

  it('SSH 目标：以 echo + 1500ms 超时探测往返耗时，推送整数毫秒', async () => {
    let clock = 1000
    const exec = vi.fn(async () => {
      clock += 24.4
      return { code: 0, stdout: '' }
    })
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => 'ssh-1',
      exec,
      now: () => clock,
      memorySnapshot: memory(4.8),
      cpuSnapshot: () => [cpuTimes(0, 0)],
    })

    await sampler.tick()
    expect(exec).toHaveBeenCalledWith('ssh-1', 'echo', 1500)
    expect(sentMetrics(send).at(-1)?.rtt).toBe(24)
  })

  it('切到本地会话后清空旧延迟且不再调用 exec', async () => {
    let target: string | null = 'ssh-1'
    let clock = 0
    const exec = vi.fn(async () => {
      clock += 12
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

    await sampler.tick()
    expect(sentMetrics(send).at(-1)?.rtt).toBe(12)

    target = null
    await sampler.tick()
    expect(exec).toHaveBeenCalledTimes(1)
    expect(sentMetrics(send).at(-1)?.rtt).toBeNull()
  })

  it('setTarget(null)：立即清空旧 RTT 并推送，不采样、不探测', async () => {
    let target: string | null = 'ssh-1'
    let clock = 0
    const exec = vi.fn(async () => {
      clock += 12
      return { code: 0, stdout: '' }
    })
    const cpuSnapshot = vi.fn(() => [cpuTimes(0, 0)])
    const memorySnapshot = vi.fn(memory(4.8))
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => target,
      exec,
      now: () => clock,
      probeIntervalMs: 0,
      cpuSnapshot,
      memorySnapshot,
    })

    await sampler.tick()
    expect(sentMetrics(send).at(-1)?.rtt).toBe(12)
    const counts = {
      send: sentMetrics(send).length,
      exec: exec.mock.calls.length,
      cpu: cpuSnapshot.mock.calls.length,
      memory: memorySnapshot.mock.calls.length,
    }

    target = null
    sampler.setTarget(null)
    expect(sentMetrics(send)).toHaveLength(counts.send + 1)
    expect(sentMetrics(send).at(-1)).toEqual({ cpu: null, memoryUsed: 4.8, memoryTotal: 16, rtt: null })
    expect(exec).toHaveBeenCalledTimes(counts.exec)
    expect(cpuSnapshot).toHaveBeenCalledTimes(counts.cpu)
    expect(memorySnapshot).toHaveBeenCalledTimes(counts.memory)

    // 目标未变化时再次 setTarget 不重复推送。
    sampler.setTarget(null)
    expect(sentMetrics(send)).toHaveLength(counts.send + 1)
  })

  it('setTarget 切到另一 SSH 会话：立即清旧值，下一轮探测新会话', async () => {
    let target: string | null = 'ssh-1'
    let clock = 0
    const exec = vi.fn(async (sessionId: string) => {
      clock += sessionId === 'ssh-1' ? 12 : 30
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

    await sampler.tick()
    expect(sentMetrics(send).at(-1)?.rtt).toBe(12)
    const before = sentMetrics(send).length

    target = 'ssh-2'
    sampler.setTarget('ssh-2')
    expect(exec).toHaveBeenCalledTimes(1) // 切目标本身不触发探测
    expect(sentMetrics(send)).toHaveLength(before + 1)
    expect(sentMetrics(send).at(-1)?.rtt).toBeNull()

    await sampler.tick()
    expect(exec).toHaveBeenLastCalledWith('ssh-2', 'echo', 1500)
    expect(sentMetrics(send).at(-1)?.rtt).toBe(30)
  })

  it('尚未采样（全 null）时 setTarget 不推送、不采样、不探测', () => {
    const exec = vi.fn()
    const cpuSnapshot = vi.fn(() => [cpuTimes(0, 0)])
    const memorySnapshot = vi.fn(memory(4.8))
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => null,
      exec,
      cpuSnapshot,
      memorySnapshot,
    })

    sampler.setTarget('ssh-1')
    sampler.setTarget(null)
    expect(send).not.toHaveBeenCalled()
    expect(exec).not.toHaveBeenCalled()
    expect(cpuSnapshot).not.toHaveBeenCalled()
    expect(memorySnapshot).not.toHaveBeenCalled()
  })

  it('exec 失败只让 rtt 为 null，CPU/内存照常推送', async () => {
    const exec = vi.fn(async () => {
      throw new Error('E_NO_EXEC')
    })
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => 'gone',
      exec,
      cpuSnapshot: () => [cpuTimes(0, 0)],
      memorySnapshot: memory(4.8),
    })

    await sampler.tick()
    expect(sentMetrics(send).at(-1)).toMatchObject({ cpu: null, memoryUsed: 4.8, rtt: null })
  })

  it('exec 超时降级为 rtt=null，不中断后续采样', async () => {
    let clock = 0
    const exec = vi
      .fn()
      .mockImplementationOnce(() => new Promise<never>(() => {}))
      .mockImplementation(async () => {
        clock += 18
        return { code: 0, stdout: '' }
      })
    const send = vi.fn()
    let times = [cpuTimes(0, 0)]
    const sampler = createMetrics({
      send,
      getTarget: () => 'ssh-1',
      exec,
      now: () => clock,
      probeTimeoutMs: 20,
      probeIntervalMs: 0,
      cpuSnapshot: () => times,
      memorySnapshot: memory(4.8),
    })

    await sampler.tick()
    expect(exec).toHaveBeenCalledTimes(1)
    expect(sentMetrics(send).at(-1)).toMatchObject({ cpu: null, memoryUsed: 4.8, rtt: null })

    // 探测超时后，下一轮仍会采样 CPU 并重新探测 RTT。
    times = [cpuTimes(100, 100)]
    await sampler.tick()
    expect(exec).toHaveBeenCalledTimes(2)
    expect(sentMetrics(send).at(-1)).toEqual({ cpu: 50, memoryUsed: 4.8, memoryTotal: 16, rtt: 18 })
  })

  it('展示精度（CPU 整数、内存 0.1GB）未变化时不重复推送', async () => {
    let times = [cpuTimes(0, 0)]
    let used = 4.8
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => null,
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
    const exec = vi.fn(async () => {
      clock += roundTrip
      return { code: 0, stdout: '' }
    })
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => 'ssh-1',
      exec,
      now: () => clock,
      probeIntervalMs: 0,
      cpuSnapshot: () => [cpuTimes(0, 0)],
      memorySnapshot: memory(4.8),
    })

    await sampler.tick() // rtt 24（lastSent.rtt 基线）
    expect(sentMetrics(send).at(-1)?.rtt).toBe(24)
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

  it('RTT 从 null 变为值、以及从值回落到 null 都推送', async () => {
    let target: string | null = null
    let clock = 0
    let fail = false
    const exec = vi.fn(async () => {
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

    await sampler.tick() // 无目标：rtt null
    expect(exec).not.toHaveBeenCalled()
    const baseline = sentMetrics(send).length
    expect(sentMetrics(send).at(-1)?.rtt).toBeNull()

    target = 'ssh-1'
    await sampler.tick() // null → 24ms
    expect(exec).toHaveBeenCalledTimes(1)
    expect(sentMetrics(send)).toHaveLength(baseline + 1)
    expect(sentMetrics(send).at(-1)?.rtt).toBe(24)

    fail = true
    await sampler.tick() // 24ms → null
    expect(sentMetrics(send)).toHaveLength(baseline + 2)
    expect(sentMetrics(send).at(-1)?.rtt).toBeNull()
  })

  it('RTT 跨阈值级别时即使 <5ms 也推送（48→51）', async () => {
    let clock = 0
    let roundTrip = 48.2
    const exec = vi.fn(async () => {
      clock += roundTrip
      return { code: 0, stdout: '' }
    })
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => 'ssh-1',
      exec,
      now: () => clock,
      probeIntervalMs: 0,
      cpuSnapshot: () => [cpuTimes(0, 0)],
      memorySnapshot: memory(4.8),
    })

    await sampler.tick() // 48ms：ok
    expect(sentMetrics(send).at(-1)?.rtt).toBe(48)
    expect(levelOf('network', 48)).toBe('ok')
    const baseline = sentMetrics(send).length

    roundTrip = 51.2 // 51ms：较 48 仅差 3ms，但 ok → warn → 推送
    await sampler.tick()
    expect(levelOf('network', 51)).toBe('warn')
    expect(sentMetrics(send)).toHaveLength(baseline + 1)
    expect(sentMetrics(send).at(-1)?.rtt).toBe(51)
  })

  it('tick 防重入：上一轮未结束时再次 tick 不重复采样', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const exec = vi.fn(async () => {
      await gate
      return { code: 0, stdout: '' }
    })
    const cpuSnapshot = vi.fn(() => [cpuTimes(0, 0)])
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => 'ssh-1',
      exec,
      cpuSnapshot,
      memorySnapshot: memory(4.8),
    })

    const first = sampler.tick()
    const second = sampler.tick()
    expect(cpuSnapshot).toHaveBeenCalledTimes(1)
    expect(exec).toHaveBeenCalledTimes(1)

    release()
    await Promise.all([first, second])
    expect(cpuSnapshot).toHaveBeenCalledTimes(1)
    expect(exec).toHaveBeenCalledTimes(1)
  })

  it('单飞：探测未返回时到点的探测不叠加', async () => {
    vi.useFakeTimers()
    const exec = vi.fn(() => new Promise<never>(() => {}))
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => 'ssh-1',
      exec,
      intervalMs: 60_000,
      probeIntervalMs: 100,
      probeTimeoutMs: 1500,
      cpuSnapshot: () => [cpuTimes(0, 0)],
      memorySnapshot: memory(4.8),
    })

    sampler.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(exec).toHaveBeenCalledTimes(1)

    // 100ms 一次的探测定时器多次到点，但首次探测仍在途。
    await vi.advanceTimersByTimeAsync(1000)
    expect(exec).toHaveBeenCalledTimes(1)

    sampler.stop()
    await vi.advanceTimersByTimeAsync(600) // 让在途探测在 1500ms 处超时收尾
    expect(exec).toHaveBeenCalledTimes(1)
    expect(sentMetrics(send)).toHaveLength(1)
  })

  it('start 立即采样并按 intervalMs 持续，stop 后不再采样', async () => {
    vi.useFakeTimers()
    const base = Date.now()
    const cpuSnapshot = vi.fn(() => [cpuTimes(Date.now() - base, 0)])
    const send = vi.fn()
    const sampler = createMetrics({
      send,
      getTarget: () => null,
      exec: vi.fn(),
      cpuSnapshot,
      memorySnapshot: memory(4.8),
      intervalMs: 2000,
    })

    sampler.start()
    expect(cpuSnapshot).toHaveBeenCalledTimes(1)
    expect(sentMetrics(send)[0]).toMatchObject({ cpu: null, memoryUsed: 4.8, rtt: null })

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
      getWindow: () => ({ webContents: { send } }) as never,
    }
  }

  it('CMDPOWER_TEST_METRICS=1：不启动采样，但 metrics:setTarget 仍注册并校验入参', () => {
    process.env['CMDPOWER_TEST_METRICS'] = '1'
    vi.useFakeTimers()
    const send = vi.fn()
    const services = registerIpc(makeDeps((channel, payload) => send(channel, payload)))
    try {
      expect(vi.getTimerCount()).toBe(0)
      const handler = electronMock.handlers.get(IPC.metricsSetTarget) as Handler | undefined
      expect(handler).toBeTypeOf('function')
      expect(handler!({}, { sessionId: 'ssh-1' })).toEqual({ ok: true, value: null })
      expect(handler!({}, { sessionId: null })).toEqual({ ok: true, value: null })
      const invalid = handler!({}, { sessionId: 42 }) as { ok: boolean; code?: string }
      expect(invalid.ok).toBe(false)
      expect(invalid.code).toBe('E_BAD_INPUT')
      // setTarget 只更新目标/清空旧 RTT，不采样、不探测、不新增定时器；初始全 null 无变化即不推送。
      expect(vi.getTimerCount()).toBe(0)
      expect(send).not.toHaveBeenCalled()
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
    expect(send.mock.calls[0]![1]).toMatchObject({ cpu: null, rtt: null })
    expect(vi.getTimerCount()).toBeGreaterThan(0)

    services.dispose()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(send).toHaveBeenCalledTimes(1)
  })
})
