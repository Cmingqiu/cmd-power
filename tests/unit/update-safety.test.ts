import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateBackend, UpdateCheckOutcome } from '../../src/main/updates/backend'
import { UpdateService } from '../../src/main/updates/service'
import type { UpdateState } from '../../src/shared/ipc'

class SafetyBackend implements UpdateBackend {
  checkCalls = 0
  downloadCalls = 0
  installs: { silent: boolean; runAfter: boolean }[] = []
  installResponder: (() => void) | undefined
  private checkResponder: (call: number) => Promise<UpdateCheckOutcome> = async () => ({ kind: 'not-available' })
  private downloadResponder: (call: number) => Promise<void> = () => new Promise<void>(() => {})
  private readonly progressListeners = new Set<(percent: number) => void>()
  private readonly downloadedListeners = new Set<(info: { version: string; downloadedFile: string }) => void>()
  private readonly errorListeners = new Set<(error: unknown) => void>()

  respondCheck(responder: (call: number) => Promise<UpdateCheckOutcome>): void {
    this.checkResponder = responder
  }

  respondDownload(responder: (call: number) => Promise<void>): void {
    this.downloadResponder = responder
  }

  checkForUpdates(): Promise<UpdateCheckOutcome> {
    this.checkCalls += 1
    return this.checkResponder(this.checkCalls)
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

function setup(
  options: {
    autoUpdateEnabled?: boolean
    countdownSeconds?: number
    beforeInstall?: () => Promise<void> | void
    offer?: boolean
  } = {},
): { service: UpdateService; backend: SafetyBackend; states: UpdateState[] } {
  const backend = new SafetyBackend()
  if (options.offer !== false) {
    backend.respondCheck(async () => ({ kind: 'available', version: '2.0.0' }))
  }
  const states: UpdateState[] = []
  const service = new UpdateService({
    backend,
    autoUpdateEnabled: options.autoUpdateEnabled ?? true,
    onState: (state) => states.push(state),
    firstCheckDelayMs: 5000,
    intervalMs: 4 * 60 * 60 * 1000,
    countdownSeconds: options.countdownSeconds ?? 3,
    ...(options.beforeInstall ? { beforeInstall: options.beforeInstall } : {}),
  })
  return { service, backend, states }
}

async function offered(
  options: Parameters<typeof setup>[0] = {},
): Promise<{ service: UpdateService; backend: SafetyBackend; states: UpdateState[] }> {
  const created = setup(options)
  await created.service.check()
  expect(created.service.getState()).toEqual({ phase: 'available', version: '2.0.0' })
  return created
}

describe('UpdateService 活跃终端与未保存草稿的安全确认', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('有风险时首次确认不下载而进入 safety(download)，安全确认后下载完成直接安装、不倒计时也不第三次确认', async () => {
    const { service, backend, states } = await offered({ countdownSeconds: 30 })
    service.setBlockers({ connectedTerminals: 1, unsavedDrafts: 0 })

    service.confirm()
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'download' })
    expect(backend.downloadCalls).toBe(0)
    expect(backend.installs).toEqual([])

    service.confirmSafety()
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
    expect(backend.downloadCalls).toBe(1)

    backend.emitProgress(50)
    backend.emitDownloaded('2.0.0')
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])

    await vi.advanceTimersByTimeAsync(60_000)
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(backend.downloadCalls).toBe(1)
    expect(backend.installs).toHaveLength(1)
    expect(states.map((state) => state.phase)).toEqual([
      'checking',
      'available',
      'safety',
      'downloading',
      'downloading',
      'installing',
    ])
    expect(states.some((state) => state.phase === 'countdown')).toBe(false)
    expect(states.filter((state) => state.phase === 'safety')).toHaveLength(1)
  })

  it('倒计时中出现风险立即取消计时转 safety(install)；稍后回到 ready 保留包，手动重启仍需安全确认', async () => {
    const { service, backend, states } = await offered({ countdownSeconds: 10 })
    service.confirm()
    backend.emitDownloaded('2.0.0')
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 10 })
    await vi.advanceTimersByTimeAsync(3000)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 7 })

    service.setBlockers({ connectedTerminals: 0, unsavedDrafts: 1 })
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })
    const emittedAtSafety = states.length

    await vi.advanceTimersByTimeAsync(60_000)
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })
    expect(backend.installs).toEqual([])
    expect(states).toHaveLength(emittedAtSafety)

    service.later()
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    expect(backend.installs).toEqual([])

    service.installReady()
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })
    expect(backend.installs).toEqual([])

    service.confirmSafety()
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
  })

  it('下载开始后才出现风险：完成时允许保留已下载包但不倒计时，转 safety(install)，确认后直接安装', async () => {
    const { service, backend, states } = await offered({ countdownSeconds: 30 })
    service.confirm()
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })

    service.setBlockers({ connectedTerminals: 2, unsavedDrafts: 1 })
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
    backend.emitProgress(80)
    backend.emitDownloaded('2.0.0')
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })
    expect(backend.installs).toEqual([])
    expect(states.some((state) => state.phase === 'countdown')).toBe(false)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })
    expect(backend.installs).toEqual([])

    service.confirmSafety()
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(backend.installs).toHaveLength(1)
  })

  it('下载期间风险清零后完成按最新计数直接倒计时；计数为负数或小数按非负整数规范化', async () => {
    const { service, backend } = await offered({ countdownSeconds: 30 })
    service.setBlockers({ connectedTerminals: -3, unsavedDrafts: 1.9 })
    service.confirm()
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'download' })
    expect(backend.downloadCalls).toBe(0)

    service.setBlockers({ connectedTerminals: 0, unsavedDrafts: 0 })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'download' })
    expect(backend.downloadCalls).toBe(0)

    service.later()
    expect(service.getState()).toEqual({ phase: 'available', version: '2.0.0' })
    expect(backend.downloadCalls).toBe(0)
    expect(backend.installs).toEqual([])

    service.confirm()
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
    service.setBlockers({ connectedTerminals: 1, unsavedDrafts: 0 })
    service.setBlockers({ connectedTerminals: 0, unsavedDrafts: 0 })
    backend.emitDownloaded('2.0.0')
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 30 })
    expect(backend.installs).toEqual([])
  })

  it('安全确认后的计数变化不取消或重复确认；关闭自动更新仍撤销已同意的自动安装', async () => {
    const first = await offered({ countdownSeconds: 30 })
    first.service.setBlockers({ connectedTerminals: 1, unsavedDrafts: 0 })
    first.service.confirm()
    first.service.confirmSafety()
    expect(first.service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })

    first.service.setBlockers({ connectedTerminals: 4, unsavedDrafts: 3 })
    first.service.setBlockers({ connectedTerminals: 0, unsavedDrafts: 0 })
    expect(first.service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
    first.backend.emitDownloaded('2.0.0')
    expect(first.service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(first.backend.installs).toEqual([{ silent: true, runAfter: true }])
    expect(first.states.filter((state) => state.phase === 'safety')).toHaveLength(1)
    expect(first.states.some((state) => state.phase === 'countdown')).toBe(false)

    const second = await offered({ countdownSeconds: 30 })
    second.service.setBlockers({ connectedTerminals: 1, unsavedDrafts: 0 })
    second.service.confirm()
    second.service.confirmSafety()
    second.service.setAutoUpdateEnabled(false)
    expect(second.service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
    second.backend.emitDownloaded('2.0.0')
    expect(second.service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(second.backend.installs).toEqual([])

    second.service.setAutoUpdateEnabled(true)
    expect(second.service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    second.service.installReady()
    expect(second.service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })
    second.service.setAutoUpdateEnabled(false)
    expect(second.service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(second.backend.installs).toEqual([])
  })

  it('下载失败重试沿用同一次安全确认标记：再次完成仍直接安装；普通下载重试仍按最新风险转 safety', async () => {
    const confirmed = await offered({ countdownSeconds: 30 })
    confirmed.service.setBlockers({ connectedTerminals: 1, unsavedDrafts: 0 })
    confirmed.service.confirm()
    confirmed.service.confirmSafety()
    confirmed.backend.emitError(new Error('连接中断'))
    expect(confirmed.service.getState()).toMatchObject({ phase: 'error', stage: 'download', version: '2.0.0' })

    await confirmed.service.retry()
    expect(confirmed.service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
    expect(confirmed.backend.downloadCalls).toBe(2)
    confirmed.backend.emitDownloaded('2.0.0')
    expect(confirmed.service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(confirmed.backend.installs).toEqual([{ silent: true, runAfter: true }])
    expect(confirmed.states.filter((state) => state.phase === 'safety')).toHaveLength(1)

    const regular = await offered({ countdownSeconds: 30 })
    regular.service.confirm()
    regular.backend.emitError(new Error('连接中断'))
    regular.service.setBlockers({ connectedTerminals: 0, unsavedDrafts: 2 })
    await regular.service.retry()
    expect(regular.service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
    regular.backend.emitDownloaded('2.0.0')
    expect(regular.service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })
    expect(regular.backend.installs).toEqual([])
  })

  it('安装失败重试遇到风险先转 safety(install)，确认后才安装，不重新倒计时', async () => {
    const { service, backend, states } = await offered({ countdownSeconds: 30 })
    let fail = true
    backend.installResponder = () => {
      if (fail) throw new Error('安装器启动失败')
    }
    service.setBlockers({ connectedTerminals: 1, unsavedDrafts: 0 })
    service.confirm()
    service.confirmSafety()
    backend.emitDownloaded('2.0.0')
    expect(service.getState()).toEqual({
      phase: 'error',
      stage: 'install',
      message: '更新服务异常：安装器启动失败',
      version: '2.0.0',
    })
    expect(backend.installs).toHaveLength(1)
    const countdownEmissions = states.filter((state) => state.phase === 'countdown').length

    fail = false
    await service.retry()
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })
    expect(backend.installs).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })
    expect(backend.installs).toHaveLength(1)
    expect(states.filter((state) => state.phase === 'countdown')).toHaveLength(countdownEmissions)

    service.confirmSafety()
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(backend.installs).toHaveLength(2)
  })

  it('关闭自动更新合并安全状态：safety(download)→available、safety(install)→ready，且不自动安装', async () => {
    const download = await offered()
    download.service.setBlockers({ connectedTerminals: 1, unsavedDrafts: 0 })
    download.service.confirm()
    expect(download.service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'download' })
    download.service.setAutoUpdateEnabled(false)
    expect(download.service.getState()).toEqual({ phase: 'available', version: '2.0.0' })
    download.service.setAutoUpdateEnabled(true)
    expect(download.service.getState()).toEqual({ phase: 'available', version: '2.0.0' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(download.backend.downloadCalls).toBe(0)
    expect(download.backend.installs).toEqual([])

    const install = await offered({ countdownSeconds: 5 })
    install.service.confirm()
    install.backend.emitDownloaded('2.0.0')
    await vi.advanceTimersByTimeAsync(1000)
    install.service.setBlockers({ connectedTerminals: 0, unsavedDrafts: 1 })
    expect(install.service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })
    install.service.setAutoUpdateEnabled(false)
    expect(install.service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    install.service.setAutoUpdateEnabled(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(install.service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    expect(install.backend.installs).toEqual([])
  })

  it('safety 期间计数清零仍需明确确认；重复和过期动作被忽略，不产生并行下载或安装', async () => {
    const { service, backend, states } = await offered({ countdownSeconds: 5 })
    service.confirm()
    backend.emitDownloaded('2.0.0')
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 5 })
    service.setBlockers({ connectedTerminals: 0, unsavedDrafts: 1 })
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })
    service.setBlockers({ connectedTerminals: 0, unsavedDrafts: 0 })
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })

    service.confirm()
    service.installReady()
    service.cancelCountdown()
    await service.check()
    await service.retry()
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })
    expect(backend.downloadCalls).toBe(1)
    expect(backend.checkCalls).toBe(1)
    expect(backend.installs).toEqual([])

    service.later()
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    service.installReady()
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 5 })
    service.setBlockers({ connectedTerminals: 1, unsavedDrafts: 0 })
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })
    const emitted = states.length
    service.setBlockers({ connectedTerminals: 0, unsavedDrafts: 0 })
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })
    service.confirm()
    service.installReady()
    service.cancelCountdown()
    await service.check()
    await service.retry()
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })
    expect(states).toHaveLength(emitted)
    expect(backend.downloadCalls).toBe(1)
    expect(backend.checkCalls).toBe(1)
    expect(backend.installs).toEqual([])

    service.confirmSafety()
    service.confirmSafety()
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
  })
})
