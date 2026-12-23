import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateBackend, UpdateCheckOutcome } from '../../src/main/updates/backend'
import { UpdateService } from '../../src/main/updates/service'
import type { UpdateState } from '../../src/shared/ipc'

class FakeBackend implements UpdateBackend {
  calls = 0
  downloadCalls = 0
  installs: { silent: boolean; runAfter: boolean }[] = []
  installResponder: (() => void) | undefined
  private responder: (call: number) => Promise<UpdateCheckOutcome> = async () => ({ kind: 'not-available' })
  private downloadResponder: (call: number) => Promise<void> = () => new Promise<void>(() => {})
  private readonly progressListeners = new Set<(percent: number) => void>()
  private readonly downloadedListeners = new Set<(info: { version: string; downloadedFile: string }) => void>()
  private readonly errorListeners = new Set<(error: unknown) => void>()

  respond(responder: (call: number) => Promise<UpdateCheckOutcome>): void {
    this.responder = responder
  }

  respondDownload(responder: (call: number) => Promise<void>): void {
    this.downloadResponder = responder
  }

  checkForUpdates(): Promise<UpdateCheckOutcome> {
    this.calls += 1
    return this.responder(this.calls)
  }

  downloadUpdate(): Promise<void> {
    this.downloadCalls += 1
    return this.downloadResponder(this.downloadCalls)
  }

  quitAndInstall(silent: boolean, runAfter: boolean): void {
    this.installs.push({ silent, runAfter })
    this.installResponder?.()
  }

  onProgress(listener: (percent: number) => void): () => void {
    this.progressListeners.add(listener)
    return () => this.progressListeners.delete(listener)
  }

  onDownloaded(listener: (info: { version: string; downloadedFile: string }) => void): () => void {
    this.downloadedListeners.add(listener)
    return () => this.downloadedListeners.delete(listener)
  }

  onError(listener: (error: unknown) => void): () => void {
    this.errorListeners.add(listener)
    return () => this.errorListeners.delete(listener)
  }

  emitProgress(percent: number): void {
    for (const listener of [...this.progressListeners]) listener(percent)
  }

  emitDownloaded(version: string): void {
    for (const listener of [...this.downloadedListeners]) listener({ version, downloadedFile: '' })
  }

  emitError(error: unknown): void {
    for (const listener of [...this.errorListeners]) listener(error)
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

type CheckGate = ReturnType<typeof deferred<UpdateCheckOutcome>>

const staleCheckResults: { name: string; settle: (gate: CheckGate) => void }[] = [
  { name: '更高版本', settle: (gate) => gate.resolve({ kind: 'available', version: '9.9.9' }) },
  { name: '无更新', settle: (gate) => gate.resolve({ kind: 'not-available' }) },
  { name: '失败', settle: (gate) => gate.reject(new Error('旧检查失败')) },
]

function createService(
  options: {
    backend?: FakeBackend
    autoUpdateEnabled?: boolean
    firstCheckDelayMs?: number
    intervalMs?: number
    countdownSeconds?: number
    beforeInstall?: () => Promise<void> | void
  } = {},
): { service: UpdateService; backend: FakeBackend; states: UpdateState[] } {
  const backend = options.backend ?? new FakeBackend()
  const states: UpdateState[] = []
  const service = new UpdateService({
    backend,
    autoUpdateEnabled: options.autoUpdateEnabled ?? true,
    onState: (state) => states.push(state),
    firstCheckDelayMs: options.firstCheckDelayMs ?? 5000,
    intervalMs: options.intervalMs ?? 4 * 60 * 60 * 1000,
    ...(options.countdownSeconds !== undefined ? { countdownSeconds: options.countdownSeconds } : {}),
    ...(options.beforeInstall ? { beforeInstall: options.beforeInstall } : {}),
  })
  return { service, backend, states }
}

describe('UpdateService 检查状态机', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('启动后延迟约 5 秒才首次自动检查，检查中为 checking，无新版进入 up-to-date', async () => {
    const pending = deferred<UpdateCheckOutcome>()
    const { service, backend, states } = createService()
    backend.respond(() => pending.promise)

    expect(service.getState()).toEqual({ phase: 'idle' })
    service.start()
    expect(backend.calls).toBe(0)

    await vi.advanceTimersByTimeAsync(4999)
    expect(backend.calls).toBe(0)
    expect(service.getState()).toEqual({ phase: 'idle' })

    await vi.advanceTimersByTimeAsync(1)
    expect(backend.calls).toBe(1)
    expect(service.getState()).toEqual({ phase: 'checking' })
    expect(states.at(-1)).toEqual({ phase: 'checking' })

    pending.resolve({ kind: 'not-available' })
    await vi.advanceTimersByTimeAsync(0)
    expect(service.getState()).toEqual({ phase: 'up-to-date' })
    expect(states.map((state) => state.phase)).toEqual(['checking', 'up-to-date'])
  })

  it('首次检查后每 4 小时自动检查一次', async () => {
    const { service, backend } = createService()
    service.start()

    await vi.advanceTimersByTimeAsync(5000)
    expect(backend.calls).toBe(1)
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000 - 1)
    expect(backend.calls).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(backend.calls).toBe(2)
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
    expect(backend.calls).toBe(3)
  })

  it('关闭自动更新会清除定时器、不再自动请求；手动检查仍可用；重新开启恢复首检与周期', async () => {
    const { service, backend } = createService()
    service.start()
    await vi.advanceTimersByTimeAsync(3000)
    service.setAutoUpdateEnabled(false)
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
    expect(backend.calls).toBe(0)

    await service.check()
    expect(backend.calls).toBe(1)
    expect(service.getState()).toEqual({ phase: 'up-to-date' })

    service.setAutoUpdateEnabled(true)
    await vi.advanceTimersByTimeAsync(4999)
    expect(backend.calls).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(backend.calls).toBe(2)
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
    expect(backend.calls).toBe(3)

    service.setAutoUpdateEnabled(false)
    await vi.advanceTimersByTimeAsync(8 * 60 * 60 * 1000)
    expect(backend.calls).toBe(3)
  })

  it('自动更新初始关闭时不自动检查；手动检查立即可用', async () => {
    const { service, backend } = createService({ autoUpdateEnabled: false })
    service.start()
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
    expect(backend.calls).toBe(0)
    expect(service.getState()).toEqual({ phase: 'idle' })

    await service.check()
    expect(backend.calls).toBe(1)
    expect(service.getState()).toEqual({ phase: 'up-to-date' })
  })

  it('重复设置为开启不会重置已排定的首次检查', async () => {
    const { service, backend } = createService()
    service.start()
    await vi.advanceTimersByTimeAsync(3000)
    service.setAutoUpdateEnabled(true)
    await vi.advanceTimersByTimeAsync(1999)
    expect(backend.calls).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(backend.calls).toBe(1)
  })

  it('检查在途时重复手动检查与定时检查都被忽略，只发一次后端请求', async () => {
    const pending = deferred<UpdateCheckOutcome>()
    const { service, backend, states } = createService()
    backend.respond(() => pending.promise)

    const first = service.check()
    expect(backend.calls).toBe(1)
    expect(service.getState()).toEqual({ phase: 'checking' })
    await service.check()
    service.start()
    await vi.advanceTimersByTimeAsync(5000)
    expect(backend.calls).toBe(1)

    pending.resolve({ kind: 'not-available' })
    await first
    expect(service.getState()).toEqual({ phase: 'up-to-date' })
    expect(states.map((state) => state.phase)).toEqual(['checking', 'up-to-date'])
  })

  it('发现新版本进入 available 且不下载；待处理期间定时检查继续运行，同版本静默保留，更高版本进入新 available', async () => {
    let reply: UpdateCheckOutcome = { kind: 'available', version: '1.2.3' }
    const { service, backend, states } = createService()
    backend.respond(async () => reply)
    service.start()

    await vi.advanceTimersByTimeAsync(5000)
    expect(backend.calls).toBe(1)
    expect(service.getState()).toEqual({ phase: 'available', version: '1.2.3' })
    expect(service.getState().phase).not.toBe('downloading')
    expect(states.map((state) => state.phase)).toEqual(['checking', 'available'])

    const emitted = states.length
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
    expect(backend.calls).toBe(2)
    expect(service.getState()).toEqual({ phase: 'available', version: '1.2.3' })
    // 待处理状态下的后台查询不闪 checking，同版本不重复推送。
    expect(states).toHaveLength(emitted)

    reply = { kind: 'available', version: '1.3.0' }
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
    expect(backend.calls).toBe(3)
    expect(service.getState()).toEqual({ phase: 'available', version: '1.3.0' })
    expect(states.at(-1)).toEqual({ phase: 'available', version: '1.3.0' })
    expect(states.filter((state) => state.phase === 'checking')).toHaveLength(1)

    reply = { kind: 'available', version: '1.4.0' }
    await service.check()
    expect(backend.calls).toBe(4)
    expect(service.getState()).toEqual({ phase: 'available', version: '1.4.0' })
    expect(states.slice(-2)).toEqual([{ phase: 'checking' }, { phase: 'available', version: '1.4.0' }])
  })

  it('available 待处理期间自动检查失败保留原状态并附加错误码；后续成功检查清除错误，源不再提供更新时进入 up-to-date', async () => {
    let reply: UpdateCheckOutcome = { kind: 'available', version: '1.2.3' }
    let fail = false
    const { service, backend, states } = createService()
    backend.respond(async () => {
      if (fail) throw new Error('暂时无法连接更新服务器')
      return reply
    })
    service.start()
    await vi.advanceTimersByTimeAsync(5000)
    expect(service.getState()).toEqual({ phase: 'available', version: '1.2.3' })
    const emitted = states.length

    fail = true
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
    expect(backend.calls).toBe(2)
    const failed = { phase: 'available', version: '1.2.3', checkError: 'E_UPDATE_NETWORK' } as const
    expect(service.getState()).toEqual(failed)
    expect(states).toHaveLength(emitted + 1)
    expect(states.at(-1)).toEqual(failed)
    expect(states.some((state) => state.phase === 'error')).toBe(false)

    fail = false
    reply = { kind: 'available', version: '1.2.3' }
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
    expect(backend.calls).toBe(3)
    expect(service.getState()).toEqual({ phase: 'available', version: '1.2.3' })
    expect(states).toHaveLength(emitted + 2)
    expect(states.at(-1)).toEqual({ phase: 'available', version: '1.2.3' })

    reply = { kind: 'not-available' }
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
    expect(backend.calls).toBe(4)
    expect(service.getState()).toEqual({ phase: 'up-to-date' })
    expect(states.at(-1)).toEqual({ phase: 'up-to-date' })
  })

  it('待处理静默检查在途时忽略重复定时/手动检查；确认更新在途生效并丢弃过期结果', async () => {
    let first = true
    const gate = deferred<UpdateCheckOutcome>()
    const { service, backend, states } = createService()
    backend.respond(async () => {
      if (first) {
        first = false
        return { kind: 'available', version: '1.2.3' }
      }
      return gate.promise
    })
    service.start()
    await vi.advanceTimersByTimeAsync(5000)
    expect(service.getState()).toEqual({ phase: 'available', version: '1.2.3' })
    const emitted = states.length

    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
    expect(backend.calls).toBe(2)
    expect(service.getState()).toEqual({ phase: 'available', version: '1.2.3' })
    await service.check()
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
    expect(backend.calls).toBe(2)
    expect(states).toHaveLength(emitted)

    service.confirm()
    expect(backend.downloadCalls).toBe(1)
    expect(service.getState()).toEqual({ phase: 'downloading', version: '1.2.3', percent: 0 })
    const afterConfirm = states.length

    gate.resolve({ kind: 'available', version: '1.2.3' })
    await vi.advanceTimersByTimeAsync(0)
    expect(service.getState()).toEqual({ phase: 'downloading', version: '1.2.3', percent: 0 })
    expect(states).toHaveLength(afterConfirm)
  })

  it('available 静默检查在途时确认更新立即生效，旧检查随后返回更高版本/无更新/失败都不覆盖下载与重启流程', async () => {
    for (const stale of staleCheckResults) {
      const gate = deferred<UpdateCheckOutcome>()
      const { service, backend, states } = createService({ countdownSeconds: 2 })
      backend.respond(async (call) => {
        if (call === 1) return { kind: 'available', version: '1.2.3' }
        return gate.promise
      })
      service.start()
      await vi.advanceTimersByTimeAsync(5000)
      expect(service.getState(), stale.name).toEqual({ phase: 'available', version: '1.2.3' })

      await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
      expect(backend.calls, stale.name).toBe(2)
      expect(service.getState(), stale.name).toEqual({ phase: 'available', version: '1.2.3' })

      service.confirm()
      expect(backend.downloadCalls, stale.name).toBe(1)
      expect(service.getState(), stale.name).toEqual({ phase: 'downloading', version: '1.2.3', percent: 0 })

      stale.settle(gate)
      await vi.advanceTimersByTimeAsync(0)
      expect(service.getState(), stale.name).toEqual({ phase: 'downloading', version: '1.2.3', percent: 0 })
      expect(states.some((state) => state.phase === 'error'), stale.name).toBe(false)

      backend.emitDownloaded('1.2.3')
      expect(service.getState(), stale.name).toEqual({ phase: 'countdown', version: '1.2.3', seconds: 2 })
      await vi.advanceTimersByTimeAsync(2000)
      expect(service.getState(), stale.name).toEqual({ phase: 'installing', version: '1.2.3' })
      expect(backend.installs, stale.name).toHaveLength(1)
      service.dispose()
    }
  })

  it('ready 静默检查在途时 installReady 立即生效，旧检查随后返回更高版本/无更新/失败都不打断重启倒计时', async () => {
    for (const stale of staleCheckResults) {
      const gate = deferred<UpdateCheckOutcome>()
      const { service, backend } = createService({ firstCheckDelayMs: 10, intervalMs: 100, countdownSeconds: 2 })
      backend.respond(async (call) => {
        if (call === 1) return { kind: 'available', version: '2.0.0' }
        return gate.promise
      })
      service.start()
      await vi.advanceTimersByTimeAsync(10)
      expect(service.getState(), stale.name).toEqual({ phase: 'available', version: '2.0.0' })
      service.confirm()
      backend.emitDownloaded('2.0.0')
      expect(service.getState(), stale.name).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
      service.cancelCountdown()
      expect(service.getState(), stale.name).toEqual({ phase: 'ready', version: '2.0.0' })

      await vi.advanceTimersByTimeAsync(100)
      expect(backend.calls, stale.name).toBe(2)
      expect(service.getState(), stale.name).toEqual({ phase: 'ready', version: '2.0.0' })

      service.installReady()
      expect(service.getState(), stale.name).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })

      stale.settle(gate)
      await vi.advanceTimersByTimeAsync(0)
      expect(service.getState(), stale.name).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })

      await vi.advanceTimersByTimeAsync(2000)
      expect(service.getState(), stale.name).toEqual({ phase: 'installing', version: '2.0.0' })
      expect(backend.installs, stale.name).toHaveLength(1)
      service.dispose()
    }
  })

  it('静默检查在途时进入安全确认：稍后与再次确认不被忽略，旧检查结果仍被丢弃', async () => {
    const gate = deferred<UpdateCheckOutcome>()
    const { service, backend } = createService({ firstCheckDelayMs: 10, intervalMs: 100, countdownSeconds: 2 })
    backend.respond(async (call) => (call === 1 ? { kind: 'available', version: '2.0.0' } : gate.promise))
    service.start()
    await vi.advanceTimersByTimeAsync(10)
    await vi.advanceTimersByTimeAsync(100)
    expect(backend.calls).toBe(2)

    service.setBlockers({ connectedTerminals: 1, unsavedDrafts: 0 })
    service.confirm()
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'download' })
    service.later()
    expect(service.getState()).toEqual({ phase: 'available', version: '2.0.0' })
    service.confirm()
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'download' })
    service.confirmSafety()
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })

    gate.resolve({ kind: 'available', version: '9.9.9' })
    await vi.advanceTimersByTimeAsync(0)
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
    service.dispose()
  })

  it('available 静默检查在途时关闭自动更新：旧检查成功/失败都丢弃并停止后续自动检查；重新开启后新检查正常', async () => {
    for (const stale of staleCheckResults) {
      const gate = deferred<UpdateCheckOutcome>()
      const { service, backend, states } = createService({ firstCheckDelayMs: 10, intervalMs: 100 })
      backend.respond(async (call) => {
        if (call === 1) return { kind: 'available', version: '2.0.0' }
        if (call === 2) return gate.promise
        return { kind: 'available', version: '3.0.0' }
      })
      service.start()
      await vi.advanceTimersByTimeAsync(10)
      await vi.advanceTimersByTimeAsync(100)
      expect(backend.calls, stale.name).toBe(2)
      service.setAutoUpdateEnabled(false)
      stale.settle(gate)
      await vi.advanceTimersByTimeAsync(0)
      expect(service.getState(), stale.name).toEqual({ phase: 'available', version: '2.0.0' })
      const emitted = states.length
      await vi.advanceTimersByTimeAsync(1000)
      expect(backend.calls, stale.name).toBe(2)
      expect(states, stale.name).toHaveLength(emitted)

      service.setAutoUpdateEnabled(true)
      await vi.advanceTimersByTimeAsync(10)
      expect(backend.calls, stale.name).toBe(3)
      expect(service.getState(), stale.name).toEqual({ phase: 'available', version: '3.0.0' })
      service.dispose()
    }
  })

  it('非静默自动检查在途时关闭自动更新：丢弃结果并退出 checking，手动检查仍可用', async () => {
    for (const stale of staleCheckResults) {
      const gate = deferred<UpdateCheckOutcome>()
      const { service, backend, states } = createService()
      backend.respond(async (call) => (call === 1 ? gate.promise : { kind: 'available', version: '2.0.0' }))
      service.start()
      await vi.advanceTimersByTimeAsync(5000)
      expect(service.getState(), stale.name).toEqual({ phase: 'checking' })
      service.setAutoUpdateEnabled(false)
      stale.settle(gate)
      await vi.advanceTimersByTimeAsync(0)
      expect(service.getState(), stale.name).toEqual({ phase: 'idle' })
      expect(states.some((state) => state.phase === 'available' || state.phase === 'error'), stale.name).toBe(false)
      await service.check()
      expect(service.getState(), stale.name).toEqual({ phase: 'available', version: '2.0.0' })
      service.dispose()
    }
  })

  it('静默检查失败附加的 checkError 在确认更新/取消倒计时后安装时清除', async () => {
    let failNext = false
    const { service, backend } = createService({ firstCheckDelayMs: 10, intervalMs: 100, countdownSeconds: 2 })
    backend.respond(async (call) => {
      if (call === 1) return { kind: 'available', version: '2.0.0' }
      if (failNext) throw new Error('后台检查失败')
      return { kind: 'available', version: '2.0.0' }
    })
    service.start()
    await vi.advanceTimersByTimeAsync(10)
    failNext = true
    await vi.advanceTimersByTimeAsync(100)
    expect(service.getState()).toEqual({ phase: 'available', version: '2.0.0', checkError: 'E_UPDATE_UNKNOWN' })

    service.confirm()
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
    backend.emitDownloaded('2.0.0')
    service.cancelCountdown()
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })

    await vi.advanceTimersByTimeAsync(100)
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0', checkError: 'E_UPDATE_UNKNOWN' })
    service.installReady()
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    service.dispose()
  })

  it('下载/安全确认/倒计时/安装等忙碌阶段跳过定时检查', async () => {
    const { service, backend } = createService({ firstCheckDelayMs: 10, intervalMs: 100, countdownSeconds: 30 })
    backend.respond(async () => ({ kind: 'available', version: '2.0.0' }))
    backend.respondDownload(() => new Promise<void>(() => {}))
    service.start()
    await vi.advanceTimersByTimeAsync(10)
    expect(service.getState()).toEqual({ phase: 'available', version: '2.0.0' })

    service.confirm()
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
    await vi.advanceTimersByTimeAsync(250)
    expect(backend.calls).toBe(1)

    backend.emitDownloaded('2.0.0')
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 30 })
    await vi.advanceTimersByTimeAsync(250)
    expect(backend.calls).toBe(1)

    service.setBlockers({ connectedTerminals: 1, unsavedDrafts: 0 })
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })
    await vi.advanceTimersByTimeAsync(250)
    expect(backend.calls).toBe(1)

    service.confirmSafety()
    await vi.advanceTimersByTimeAsync(0)
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    await vi.advanceTimersByTimeAsync(250)
    expect(backend.calls).toBe(1)
  })

  it('只接受正式稳定版：预发布版本按已是最新处理', async () => {
    const { service, backend } = createService({ autoUpdateEnabled: false })
    backend.respond(async () => ({ kind: 'available', version: '2.0.0-beta.1' }))
    await service.check()
    expect(service.getState()).toEqual({ phase: 'up-to-date' })
  })

  it('检查失败进入 error(check)：只上报稳定错误码，不暴露原始异常，且不卡住后续定时/手动检查', async () => {
    const { service, backend } = createService()
    backend.respond(async (call) => {
      if (call === 1) {
        throw Object.assign(new Error('net::ERR_INTERNET_DISCONNECTED'), { code: 'ENOTFOUND' })
      }
      if (call === 2) throw new Error('boom\n    at secret-stack-frame')
      return { kind: 'available', version: '1.1.0' }
    })
    service.start()

    await vi.advanceTimersByTimeAsync(5000)
    expect(backend.calls).toBe(1)
    expect(service.getState()).toEqual({
      phase: 'error',
      stage: 'check',
      code: 'E_UPDATE_NETWORK',
    })

    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000 - 1)
    expect(backend.calls).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(backend.calls).toBe(2)
    const failed = service.getState()
    expect(failed.phase).toBe('error')
    if (failed.phase === 'error') {
      expect(failed.stage).toBe('check')
      expect(failed.code).toBe('E_UPDATE_UNKNOWN')
      const serialized = JSON.stringify(failed)
      expect(serialized).not.toContain('boom')
      expect(serialized).not.toContain('secret-stack-frame')
      expect(serialized).not.toContain('\n')
    }

    await service.check()
    expect(backend.calls).toBe(3)
    expect(service.getState()).toEqual({ phase: 'available', version: '1.1.0' })
  })

  it('dispose 后不再定时检查，在途的检查结果也不再推送状态', async () => {
    const pending = deferred<UpdateCheckOutcome>()
    const { service, backend, states } = createService()
    backend.respond(() => pending.promise)
    service.start()
    await vi.advanceTimersByTimeAsync(5000)
    expect(service.getState()).toEqual({ phase: 'checking' })
    const emitted = states.length

    service.dispose()
    pending.resolve({ kind: 'not-available' })
    await vi.advanceTimersByTimeAsync(0)
    expect(service.getState()).toEqual({ phase: 'checking' })
    expect(states).toHaveLength(emitted)
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
    expect(backend.calls).toBe(1)
  })
})

describe('UpdateService 下载、倒计时与安装', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  async function offerUpdate(options: Parameters<typeof createService>[0] = {}) {
    const created = createService(options)
    created.backend.respond(async () => ({ kind: 'available', version: '2.0.0' }))
    await created.service.check()
    expect(created.service.getState()).toEqual({ phase: 'available', version: '2.0.0' })
    return created
  }

  it('确认一次后下载进度 0..100，完成后 10 秒倒计时，到点先落盘再静默安装并自启', async () => {
    const flush = deferred<void>()
    const beforeInstall = vi.fn(() => flush.promise)
    const { service, backend, states } = await offerUpdate({ beforeInstall })
    expect(backend.downloadCalls).toBe(0)

    service.confirm()
    expect(backend.downloadCalls).toBe(1)
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })

    backend.emitProgress(42.4)
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 42 })
    backend.emitProgress(-5)
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
    backend.emitProgress(140)
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 100 })

    backend.emitDownloaded('2.0.0')
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 10 })
    await vi.advanceTimersByTimeAsync(999)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 10 })
    await vi.advanceTimersByTimeAsync(1)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 9 })
    for (const seconds of [8, 7, 6, 5, 4, 3, 2, 1]) {
      await vi.advanceTimersByTimeAsync(1000)
      expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds })
    }
    await vi.advanceTimersByTimeAsync(1000)
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(beforeInstall).toHaveBeenCalledTimes(1)
    expect(backend.installs).toEqual([])

    flush.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
    expect(states.map((state) => state.phase)).toEqual(expect.arrayContaining(['downloading', 'countdown', 'installing']))
  })

  it('取消倒计时转 ready 且不安装；重启并安装重新走完整倒计时后才调用安装', async () => {
    const { service, backend } = await offerUpdate({ countdownSeconds: 4 })
    service.confirm()
    backend.emitDownloaded('2.0.0')
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 4 })

    await vi.advanceTimersByTimeAsync(2000)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    service.cancelCountdown()
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })

    await vi.advanceTimersByTimeAsync(60_000)
    expect(backend.installs).toEqual([])
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })

    service.installReady()
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 4 })
    await vi.advanceTimersByTimeAsync(3999)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 1 })
    expect(backend.installs).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
  })

  it('倒计时中普通退出（dispose）会停止倒计时，不再调用安装', async () => {
    const { service, backend, states } = await offerUpdate({ countdownSeconds: 3 })
    service.confirm()
    backend.emitDownloaded('2.0.0')
    await vi.advanceTimersByTimeAsync(1000)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    const emitted = states.length

    service.dispose()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(backend.installs).toEqual([])
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    expect(states).toHaveLength(emitted)
  })

  it('下载中关闭自动更新：下载继续并进入 ready，不自动安装；重新打开不恢复已取消的自动安装', async () => {
    const { service, backend } = await offerUpdate()
    service.confirm()
    service.setAutoUpdateEnabled(false)
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })

    service.setAutoUpdateEnabled(true)
    backend.emitProgress(80)
    backend.emitDownloaded('2.0.0')
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    expect(backend.installs).toEqual([])

    service.installReady()
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 10 })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
  })

  it('倒计时中关闭自动更新：立即转 ready 不安装；重新打开不恢复，手动重启仍走倒计时', async () => {
    const { service, backend } = await offerUpdate({ countdownSeconds: 5 })
    service.confirm()
    backend.emitDownloaded('2.0.0')
    await vi.advanceTimersByTimeAsync(1000)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 4 })

    service.setAutoUpdateEnabled(false)
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    await vi.advanceTimersByTimeAsync(60_000)
    service.setAutoUpdateEnabled(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    expect(backend.installs).toEqual([])

    service.installReady()
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 5 })
    await vi.advanceTimersByTimeAsync(4999)
    expect(backend.installs).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
  })

  it('ready 时关闭自动更新保持待安装，重新打开不自动安装；手动重启仍可用', async () => {
    const { service, backend } = await offerUpdate({ countdownSeconds: 2 })
    service.confirm()
    backend.emitDownloaded('2.0.0')
    await vi.advanceTimersByTimeAsync(1000)
    service.cancelCountdown()
    service.setAutoUpdateEnabled(false)
    service.setAutoUpdateEnabled(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    expect(backend.installs).toEqual([])

    service.installReady()
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    await vi.advanceTimersByTimeAsync(2000)
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
  })

  it('available 时关闭自动更新仍可手动确认，确认后照常下载、倒计时与安装', async () => {
    const { service, backend } = await offerUpdate({ countdownSeconds: 3 })
    service.setAutoUpdateEnabled(false)
    expect(service.getState()).toEqual({ phase: 'available', version: '2.0.0' })
    expect(backend.downloadCalls).toBe(0)

    service.confirm()
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
    backend.emitDownloaded('2.0.0')
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 3 })
    await vi.advanceTimersByTimeAsync(3000)
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
  })

  it('自动更新关闭时手动检查发现新版，点击下载并更新仍一次授权下载、倒计时与安装', async () => {
    const { service, backend } = createService({ autoUpdateEnabled: false, countdownSeconds: 2 })
    backend.respond(async () => ({ kind: 'available', version: '2.0.0' }))
    await service.check()
    expect(service.getState()).toEqual({ phase: 'available', version: '2.0.0' })
    expect(backend.downloadCalls).toBe(0)

    service.confirm()
    expect(backend.downloadCalls).toBe(1)
    backend.emitDownloaded('2.0.0')
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    await vi.advanceTimersByTimeAsync(2000)
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
  })

  it('下载 error 事件与 Promise 拒绝都归到 error(download, version)，只报一次且不自动循环；重试沿用版本授权', async () => {
    const first = deferred<void>()
    const second = deferred<void>()
    let attempt = 0
    const { service, backend, states } = await offerUpdate()
    backend.respondDownload(() => {
      attempt += 1
      return attempt === 1 ? first.promise : second.promise
    })
    service.confirm()
    backend.emitError(Object.assign(new Error('net::ERR_INTERNET_DISCONNECTED'), { code: 'ECONNRESET' }))
    expect(service.getState()).toEqual({
      phase: 'error',
      stage: 'download',
      code: 'E_UPDATE_NETWORK',
      version: '2.0.0',
    })
    const errorEmissions = states.filter((state) => state.phase === 'error').length

    first.reject(new Error('同一笔下载失败再次拒绝'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(service.getState()).toMatchObject({ phase: 'error', stage: 'download', version: '2.0.0' })
    expect(states.filter((state) => state.phase === 'error')).toHaveLength(errorEmissions)
    expect(backend.downloadCalls).toBe(1)
    expect(backend.installs).toEqual([])

    await service.retry()
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
    expect(backend.downloadCalls).toBe(2)
    backend.emitProgress(50)
    second.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 10 })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
  })

  it('下载 Promise 直接拒绝、同步抛出或缺少 downloaded 事件时都不卡在 downloading', async () => {
    const failing = await offerUpdate({ countdownSeconds: 1 })
    failing.backend.respondDownload(async () => {
      throw new Error('校验失败')
    })
    failing.service.confirm()
    await vi.advanceTimersByTimeAsync(0)
    expect(failing.service.getState()).toEqual({
      phase: 'error',
      stage: 'download',
      code: 'E_UPDATE_UNKNOWN',
      version: '2.0.0',
    })
    let completed = false
    failing.backend.respondDownload(async () => {
      completed = true
      failing.backend.emitDownloaded('2.0.0')
    })
    await failing.service.retry()
    expect(completed).toBe(true)
    expect(failing.service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 1 })

    const throwing = await offerUpdate({ countdownSeconds: 1 })
    throwing.backend.respondDownload(() => {
      throw new Error('同步下载失败')
    })
    throwing.service.confirm()
    expect(throwing.service.getState()).toEqual({
      phase: 'error',
      stage: 'download',
      code: 'E_UPDATE_UNKNOWN',
      version: '2.0.0',
    })
  })

  it('error(check) 的 retry 会重新检查并在恢复后进入 available', async () => {
    const { service, backend } = createService()
    let fail = true
    backend.respond(async () => {
      if (fail) throw new Error('暂时无法检查')
      return { kind: 'available', version: '2.0.0' }
    })
    await service.check()
    expect(service.getState()).toMatchObject({ phase: 'error', stage: 'check' })
    fail = false
    await service.retry()
    expect(backend.calls).toBe(2)
    expect(service.getState()).toEqual({ phase: 'available', version: '2.0.0' })
  })

  it('安装同步抛错进入 error(install, version)，不自动循环；重试重新走完整倒计时后再安装', async () => {
    const { service, backend } = await offerUpdate({ countdownSeconds: 2 })
    let fail = true
    backend.installResponder = () => {
      if (fail) throw new Error('安装器启动失败')
    }
    service.confirm()
    backend.emitDownloaded('2.0.0')
    await vi.advanceTimersByTimeAsync(2000)
    expect(service.getState()).toEqual({
      phase: 'error',
      stage: 'install',
      code: 'E_UPDATE_UNKNOWN',
      version: '2.0.0',
    })
    expect(backend.installs).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(backend.installs).toHaveLength(1)

    fail = false
    await service.retry()
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    expect(backend.installs).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1999)
    expect(backend.installs).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(backend.installs).toEqual([
      { silent: true, runAfter: true },
      { silent: true, runAfter: true },
    ])
  })

  it('安装调用后后端 error 事件归为 error(install)，不卡在 installing', async () => {
    const flush = deferred<void>()
    const { service, backend, states } = await offerUpdate({
      countdownSeconds: 1,
      beforeInstall: () => flush.promise,
    })
    service.confirm()
    backend.emitDownloaded('2.0.0')
    await vi.advanceTimersByTimeAsync(1000)
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(backend.installs).toEqual([])

    flush.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })

    backend.emitError(new Error('无法启动安装程序'))
    expect(service.getState()).toEqual({
      phase: 'error',
      stage: 'install',
      code: 'E_UPDATE_UNKNOWN',
      version: '2.0.0',
    })
    const errorEmissions = states.filter((state) => state.phase === 'error').length
    backend.emitError(new Error('重复的安装失败事件'))
    expect(states.filter((state) => state.phase === 'error')).toHaveLength(errorEmissions)
  })

  it('退出前落盘失败时仍继续安装，不会永远停在 installing', async () => {
    const beforeInstall = vi.fn(async () => {
      throw new Error('磁盘忙')
    })
    const { service, backend } = await offerUpdate({ countdownSeconds: 1, beforeInstall })
    service.confirm()
    backend.emitDownloaded('2.0.0')
    await vi.advanceTimersByTimeAsync(1000)
    await vi.advanceTimersByTimeAsync(0)
    expect(beforeInstall).toHaveBeenCalledTimes(1)
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
  })

  it('下载/倒计时/安装中的重复与过期动作安全忽略，不产生并行下载或安装', async () => {
    const pending = deferred<void>()
    const { service, backend } = await offerUpdate({ countdownSeconds: 3 })
    backend.respondDownload(() => pending.promise)
    service.confirm()
    service.confirm()
    service.installReady()
    service.cancelCountdown()
    await service.retry()
    await service.check()
    expect(backend.downloadCalls).toBe(1)
    expect(backend.calls).toBe(1)
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })

    backend.emitProgress(60)
    backend.emitDownloaded('9.9.9')
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 60 })
    backend.emitDownloaded('2.0.0')
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 3 })
    backend.emitProgress(70)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 3 })
    service.confirm()
    service.installReady()
    await service.retry()
    await service.check()
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 3 })
    expect(backend.calls).toBe(1)
    expect(backend.downloadCalls).toBe(1)

    await vi.advanceTimersByTimeAsync(1000)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    service.cancelCountdown()
    service.cancelCountdown()
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    service.confirm()
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    service.installReady()
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 3 })
    await vi.advanceTimersByTimeAsync(3000)
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])

    service.cancelCountdown()
    service.confirm()
    service.installReady()
    await service.retry()
    await service.check()
    pending.resolve()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(backend.downloadCalls).toBe(1)
    expect(backend.calls).toBe(1)
    expect(backend.installs).toHaveLength(1)
  })
})
