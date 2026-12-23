import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateBackend, UpdateCheckOutcome } from '../../src/main/updates/backend'
import { UpdateService } from '../../src/main/updates/service'
import type { UpdateState } from '../../src/shared/ipc'

class FakeBackend implements UpdateBackend {
  calls = 0
  private responder: (call: number) => Promise<UpdateCheckOutcome> = async () => ({ kind: 'not-available' })

  respond(responder: (call: number) => Promise<UpdateCheckOutcome>): void {
    this.responder = responder
  }

  checkForUpdates(): Promise<UpdateCheckOutcome> {
    this.calls += 1
    return this.responder(this.calls)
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

function createService(
  options: {
    backend?: FakeBackend
    autoUpdateEnabled?: boolean
    firstCheckDelayMs?: number
    intervalMs?: number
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

  it('发现新版本进入 available 且不下载；待处理期间定时检查跳过，手动检查可刷新版本', async () => {
    let reply: UpdateCheckOutcome = { kind: 'available', version: '1.2.3' }
    const { service, backend } = createService()
    backend.respond(async () => reply)
    service.start()

    await vi.advanceTimersByTimeAsync(5000)
    expect(backend.calls).toBe(1)
    expect(service.getState()).toEqual({ phase: 'available', version: '1.2.3' })
    expect(service.getState().phase).not.toBe('downloading')

    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
    expect(backend.calls).toBe(1)
    expect(service.getState()).toEqual({ phase: 'available', version: '1.2.3' })

    reply = { kind: 'available', version: '1.3.0' }
    await service.check()
    expect(backend.calls).toBe(2)
    expect(service.getState()).toEqual({ phase: 'available', version: '1.3.0' })
  })

  it('只接受正式稳定版：预发布版本按已是最新处理', async () => {
    const { service, backend } = createService({ autoUpdateEnabled: false })
    backend.respond(async () => ({ kind: 'available', version: '2.0.0-beta.1' }))
    await service.check()
    expect(service.getState()).toEqual({ phase: 'up-to-date' })
  })

  it('检查失败进入 error(check)：网络错误给出中文提示、不暴露堆栈，且不卡住后续定时/手动检查', async () => {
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
      message: '无法连接更新服务器，请检查网络后重试',
    })

    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000 - 1)
    expect(backend.calls).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(backend.calls).toBe(2)
    const failed = service.getState()
    expect(failed.phase).toBe('error')
    if (failed.phase === 'error') {
      expect(failed.stage).toBe('check')
      expect(failed.message).toContain('更新服务异常：boom')
      expect(failed.message).not.toContain('secret-stack-frame')
      expect(failed.message).not.toContain('\n')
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
