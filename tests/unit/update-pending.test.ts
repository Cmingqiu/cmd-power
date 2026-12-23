import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateBackend, UpdateCheckOutcome } from '../../src/main/updates/backend'
import { createFakeUpdateBackend } from '../../src/main/updates/fake-backend'
import { PendingUpdateStore, type PendingUpdate, type PendingUpdateStoreLike } from '../../src/main/updates/pending-store'
import { UpdateService } from '../../src/main/updates/service'
import type { UpdateState } from '../../src/shared/ipc'

type DownloadedInfo = { version: string; downloadedFile: string }

class PendingBackend implements UpdateBackend {
  checkCalls = 0
  downloadCalls = 0
  installs: { silent: boolean; runAfter: boolean }[] = []
  installResponder: (() => void) | undefined
  downloadResponder: (call: number) => Promise<void> = () => new Promise<void>(() => {})
  checkResponder: (call: number) => Promise<UpdateCheckOutcome> = async () => ({ kind: 'available', version: '2.0.0' })
  private readonly progressListeners = new Set<(percent: number) => void>()
  private readonly downloadedListeners = new Set<(info: DownloadedInfo) => void>()
  private readonly errorListeners = new Set<(error: unknown) => void>()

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

  onDownloaded(listener: (info: DownloadedInfo) => void): () => void {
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

  emitDownloaded(version: string, downloadedFile = ''): void {
    for (const listener of [...this.downloadedListeners]) listener({ version, downloadedFile })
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
  { name: '更高版本', settle: (gate) => gate.resolve({ kind: 'available', version: '3.0.0' }) },
  { name: '无更新', settle: (gate) => gate.resolve({ kind: 'not-available' }) },
  { name: '失败', settle: (gate) => gate.reject(new Error('旧检查失败')) },
]

const directories: string[] = []

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'cmdpower-update-pending-'))
  directories.push(directory)
  return directory
}

function installerFile(directory: string, name = 'cmdpower-2.0.0.exe'): string {
  const file = join(directory, name)
  writeFileSync(file, 'fake installer payload', 'utf8')
  return file
}

type Created = {
  service: UpdateService
  backend: PendingBackend
  states: UpdateState[]
  store: PendingUpdateStore
  directory: string
}

function createService(
  options: {
    directory?: string
    store?: PendingUpdateStoreLike
    autoUpdateEnabled?: boolean
    countdownSeconds?: number
    currentVersion?: string
    firstCheckDelayMs?: number
    intervalMs?: number
    beforeInstall?: () => Promise<void> | void
  } = {},
): Created {
  const directory = options.directory ?? tempDir()
  const store = (options.store ?? new PendingUpdateStore(directory)) as PendingUpdateStore
  const backend = new PendingBackend()
  const states: UpdateState[] = []
  const service = new UpdateService({
    backend,
    autoUpdateEnabled: options.autoUpdateEnabled ?? true,
    onState: (state) => states.push(state),
    firstCheckDelayMs: options.firstCheckDelayMs ?? 5000,
    intervalMs: options.intervalMs ?? 4 * 60 * 60 * 1000,
    countdownSeconds: options.countdownSeconds ?? 2,
    currentVersion: options.currentVersion ?? '0.1.0',
    pendingStore: store,
    ...(options.beforeInstall ? { beforeInstall: options.beforeInstall } : {}),
  })
  return { service, backend, states, store, directory }
}

async function offered(options: Parameters<typeof createService>[0] = {}): Promise<Created> {
  const created = createService(options)
  await created.service.check()
  expect(created.service.getState()).toEqual({ phase: 'available', version: '2.0.0' })
  return created
}

describe('UpdateService 待安装记录持久化', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
  })

  it('下载完成事件写入版本与安装包路径；事件与 Promise resolve 重复报完成只写一次、只转移一次', async () => {
    const directory = tempDir()
    const real = new PendingUpdateStore(directory)
    const writes: PendingUpdate[] = []
    const store: PendingUpdateStoreLike = {
      read: () => real.read(),
      write: (update) => {
        writes.push(update)
        real.write(update)
      },
      clear: () => real.clear(),
    }
    const { service, backend, states } = await offered({ directory, store })
    const file = installerFile(directory)
    const pending = deferred<void>()
    backend.downloadResponder = () => pending.promise

    service.confirm()
    expect(writes).toEqual([])
    backend.emitProgress(50)
    backend.emitDownloaded('2.0.0', file)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    expect(real.read()).toEqual({ version: '2.0.0', downloadedFile: file })
    expect(writes).toEqual([{ version: '2.0.0', downloadedFile: file }])

    pending.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    expect(writes).toHaveLength(1)
    expect(states.filter((state) => state.phase === 'countdown')).toHaveLength(1)
  })

  it('记录写入失败不阻断下载完成后的状态转移', async () => {
    let writes = 0
    const store: PendingUpdateStoreLike = {
      read: () => null,
      write: () => {
        writes += 1
        throw new Error('磁盘忙')
      },
      clear: () => {},
    }
    const { service, backend } = await offered({ store })
    backend.downloadResponder = async () => {}
    service.confirm()
    backend.emitDownloaded('2.0.0', 'C:\\cache\\cmdpower-2.0.0.exe')
    expect(writes).toBe(1)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    await vi.advanceTimersByTimeAsync(2000)
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
  })

  it('下载 Promise 先 resolve、完成事件后到：只补写一次记录，不重复状态转移', async () => {
    const directory = tempDir()
    const real = new PendingUpdateStore(directory)
    const writes: PendingUpdate[] = []
    const store: PendingUpdateStoreLike = {
      read: () => real.read(),
      write: (update) => {
        writes.push(update)
        real.write(update)
      },
      clear: () => real.clear(),
    }
    const { service, backend, states } = await offered({ directory, store })
    const file = installerFile(directory)
    const pending = deferred<void>()
    backend.downloadResponder = () => pending.promise
    service.confirm()
    pending.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    expect(writes).toEqual([])
    const emitted = states.length

    backend.emitDownloaded('2.0.0', file)
    expect(real.read()).toEqual({ version: '2.0.0', downloadedFile: file })
    expect(writes).toEqual([{ version: '2.0.0', downloadedFile: file }])
    expect(states).toHaveLength(emitted)

    backend.emitDownloaded('2.0.0', file)
    expect(writes).toHaveLength(1)
    expect(states).toHaveLength(emitted)
    await vi.advanceTimersByTimeAsync(2000)
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
  })

  it('重启后首次成功检查发现同版本且安装包仍在：直接进入 ready 而不是 available，不重新下载', async () => {
    const directory = tempDir()
    const store = new PendingUpdateStore(directory)
    const file = installerFile(directory)
    store.write({ version: '2.0.0', downloadedFile: file })
    const { service, backend, states } = createService({ directory, store })

    service.start()
    await vi.advanceTimersByTimeAsync(5000)

    expect(backend.checkCalls).toBe(1)
    expect(backend.downloadCalls).toBe(0)
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    expect(store.read()).toEqual({ version: '2.0.0', downloadedFile: file })

    // 待安装期间手动检查真的查询更新源；同版本且缓存有效时仍保持 ready。
    await service.check()
    expect(backend.checkCalls).toBe(2)
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    expect(store.read()).toEqual({ version: '2.0.0', downloadedFile: file })
    expect(backend.downloadCalls).toBe(0)

    // 4 小时定时检查同样继续运行，同版本不重复推送也不清掉待安装状态。
    const emitted = states.length
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
    expect(backend.checkCalls).toBe(3)
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    expect(states).toHaveLength(emitted)
    expect(store.read()).toEqual({ version: '2.0.0', downloadedFile: file })
  })

  it('ready 时手动检查发现更高版本或源不再提供该版本：清理旧待安装记录并进入对应结果', async () => {
    const higherDirectory = tempDir()
    const higherStore = new PendingUpdateStore(higherDirectory)
    const higherFile = installerFile(higherDirectory)
    higherStore.write({ version: '2.0.0', downloadedFile: higherFile })
    const higher = createService({ directory: higherDirectory, store: higherStore })
    higher.backend.checkResponder = async (call) =>
      call === 1 ? { kind: 'available', version: '2.0.0' } : { kind: 'available', version: '3.0.0' }
    await higher.service.check()
    expect(higher.service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    await higher.service.check()
    expect(higher.backend.checkCalls).toBe(2)
    expect(higher.service.getState()).toEqual({ phase: 'available', version: '3.0.0' })
    expect(higher.store.read()).toBeNull()
    expect(higher.backend.downloadCalls).toBe(0)
    expect(higher.backend.installs).toEqual([])

    const noneDirectory = tempDir()
    const noneStore = new PendingUpdateStore(noneDirectory)
    const noneFile = installerFile(noneDirectory)
    noneStore.write({ version: '2.0.0', downloadedFile: noneFile })
    const none = createService({ directory: noneDirectory, store: noneStore })
    none.backend.checkResponder = async (call) =>
      call === 1 ? { kind: 'available', version: '2.0.0' } : { kind: 'not-available' }
    await none.service.check()
    expect(none.service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    await none.service.check()
    expect(none.service.getState()).toEqual({ phase: 'up-to-date' })
    expect(none.store.read()).toBeNull()
    expect(none.backend.downloadCalls).toBe(0)
    expect(none.backend.installs).toEqual([])
  })

  it('ready 时手动检查失败进入 error(check) 并保留待安装记录；再次成功检查恢复 ready，不自动安装', async () => {
    const directory = tempDir()
    const store = new PendingUpdateStore(directory)
    const file = installerFile(directory)
    store.write({ version: '2.0.0', downloadedFile: file })
    const { service, backend } = createService({ directory, store })
    backend.checkResponder = async (call) => {
      if (call === 1) return { kind: 'available', version: '2.0.0' }
      if (call === 2) throw Object.assign(new Error('net::ERR_INTERNET_DISCONNECTED'), { code: 'ENOTFOUND' })
      return { kind: 'available', version: '2.0.0' }
    }
    await service.check()
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })

    await service.check()
    expect(service.getState()).toEqual({ phase: 'error', stage: 'check', code: 'E_UPDATE_NETWORK' })
    expect(store.read()).toEqual({ version: '2.0.0', downloadedFile: file })
    expect(backend.downloadCalls).toBe(0)
    expect(backend.installs).toEqual([])

    await service.check()
    expect(backend.checkCalls).toBe(3)
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    expect(store.read()).toEqual({ version: '2.0.0', downloadedFile: file })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(backend.downloadCalls).toBe(0)
    expect(backend.installs).toEqual([])
  })

  it('ready 待处理期间定时检查：失败保留 ready 并附加错误码，成功同版本清除错误，更高版本清记录进入 available，源不再提供时进入 up-to-date', async () => {
    const directory = tempDir()
    const store = new PendingUpdateStore(directory)
    const file = installerFile(directory)
    store.write({ version: '2.0.0', downloadedFile: file })
    const { service, backend, states } = createService({ directory, store })
    let mode: 'same' | 'error' | 'higher' = 'same'
    backend.checkResponder = async () => {
      if (mode === 'error') throw new Error('暂时无法连接')
      if (mode === 'higher') return { kind: 'available', version: '3.0.0' }
      return { kind: 'available', version: '2.0.0' }
    }
    service.start()
    await vi.advanceTimersByTimeAsync(5000)
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    const emitted = states.length

    mode = 'error'
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
    expect(backend.checkCalls).toBe(2)
    const failed = { phase: 'ready', version: '2.0.0', checkError: 'E_UPDATE_UNKNOWN' } as const
    expect(service.getState()).toEqual(failed)
    expect(states).toHaveLength(emitted + 1)
    expect(states.at(-1)).toEqual(failed)
    expect(store.read()).toEqual({ version: '2.0.0', downloadedFile: file })

    mode = 'same'
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
    expect(backend.checkCalls).toBe(3)
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    expect(states).toHaveLength(emitted + 2)
    expect(states.at(-1)).toEqual({ phase: 'ready', version: '2.0.0' })
    expect(store.read()).toEqual({ version: '2.0.0', downloadedFile: file })

    mode = 'higher'
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
    expect(backend.checkCalls).toBe(4)
    expect(service.getState()).toEqual({ phase: 'available', version: '3.0.0' })
    expect(states.at(-1)).toEqual({ phase: 'available', version: '3.0.0' })
    expect(states.filter((state) => state.phase === 'checking')).toHaveLength(1)
    expect(store.read()).toBeNull()
    service.dispose()

    const noneDirectory = tempDir()
    const noneStore = new PendingUpdateStore(noneDirectory)
    const noneFile = installerFile(noneDirectory)
    noneStore.write({ version: '2.0.0', downloadedFile: noneFile })
    const none = createService({ directory: noneDirectory, store: noneStore })
    none.backend.checkResponder = async (call) =>
      call === 1 ? { kind: 'available', version: '2.0.0' } : { kind: 'not-available' }
    none.service.start()
    await vi.advanceTimersByTimeAsync(5000)
    expect(none.service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
    expect(none.backend.checkCalls).toBe(2)
    expect(none.service.getState()).toEqual({ phase: 'up-to-date' })
    expect(noneStore.read()).toBeNull()
  })

  it('跨启动 ready 静默检查在途时 installReady 立即开始校验缓存，旧检查的更高版本/无更新/失败都不覆盖也不清记录', async () => {
    for (const stale of staleCheckResults) {
      const directory = tempDir()
      const store = new PendingUpdateStore(directory)
      const file = installerFile(directory)
      store.write({ version: '2.0.0', downloadedFile: file })
      const gate = deferred<UpdateCheckOutcome>()
      const { service, backend } = createService({ directory, store, firstCheckDelayMs: 10, intervalMs: 100 })
      backend.checkResponder = async (call) => {
        if (call === 1) return { kind: 'available', version: '2.0.0' }
        return gate.promise
      }
      service.start()
      await vi.advanceTimersByTimeAsync(10)
      expect(service.getState(), stale.name).toEqual({ phase: 'ready', version: '2.0.0' })

      await vi.advanceTimersByTimeAsync(100)
      expect(backend.checkCalls, stale.name).toBe(2)
      expect(service.getState(), stale.name).toEqual({ phase: 'ready', version: '2.0.0' })

      service.installReady()
      expect(backend.downloadCalls, stale.name).toBe(1)
      expect(service.getState(), stale.name).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })

      stale.settle(gate)
      await vi.advanceTimersByTimeAsync(0)
      expect(service.getState(), stale.name).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
      expect(store.read(), stale.name).toEqual({ version: '2.0.0', downloadedFile: file })

      backend.emitDownloaded('2.0.0', file)
      expect(service.getState(), stale.name).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
      await vi.advanceTimersByTimeAsync(2000)
      expect(service.getState(), stale.name).toEqual({ phase: 'installing', version: '2.0.0' })
      expect(backend.installs, stale.name).toHaveLength(1)
      expect(store.read(), stale.name).toEqual({ version: '2.0.0', downloadedFile: file })
      service.dispose()
    }
  })

  it('ready 静默检查在途时关闭自动更新：旧检查的更高版本/无更新/失败都丢弃，保留待安装记录且不再自动检查；重新开启后新检查正常', async () => {
    for (const stale of staleCheckResults) {
      const directory = tempDir()
      const store = new PendingUpdateStore(directory)
      const file = installerFile(directory)
      store.write({ version: '2.0.0', downloadedFile: file })
      const gate = deferred<UpdateCheckOutcome>()
      const { service, backend } = createService({ directory, store, firstCheckDelayMs: 10, intervalMs: 100 })
      backend.checkResponder = async (call) => {
        if (call === 1) return { kind: 'available', version: '2.0.0' }
        if (call === 2) return gate.promise
        return { kind: 'available', version: '3.0.0' }
      }
      service.start()
      await vi.advanceTimersByTimeAsync(10)
      expect(service.getState(), stale.name).toEqual({ phase: 'ready', version: '2.0.0' })
      await vi.advanceTimersByTimeAsync(100)
      expect(backend.checkCalls, stale.name).toBe(2)

      service.setAutoUpdateEnabled(false)
      stale.settle(gate)
      await vi.advanceTimersByTimeAsync(0)
      expect(service.getState(), stale.name).toEqual({ phase: 'ready', version: '2.0.0' })
      expect(store.read(), stale.name).toEqual({ version: '2.0.0', downloadedFile: file })
      await vi.advanceTimersByTimeAsync(1000)
      expect(backend.checkCalls, stale.name).toBe(2)
      expect(store.read(), stale.name).toEqual({ version: '2.0.0', downloadedFile: file })

      service.setAutoUpdateEnabled(true)
      await vi.advanceTimersByTimeAsync(10)
      expect(backend.checkCalls, stale.name).toBe(3)
      expect(service.getState(), stale.name).toEqual({ phase: 'available', version: '3.0.0' })
      expect(store.read(), stale.name).toBeNull()
      service.dispose()
    }
  })

  it('自动更新关闭时重启不自动检查；手动检查仍能发现缓存待安装并进入 ready', async () => {
    const directory = tempDir()
    const store = new PendingUpdateStore(directory)
    const file = installerFile(directory)
    store.write({ version: '2.0.0', downloadedFile: file })
    const { service, backend } = createService({ directory, store, autoUpdateEnabled: false })

    service.start()
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
    expect(backend.checkCalls).toBe(0)
    expect(service.getState()).toEqual({ phase: 'idle' })

    await service.check()
    expect(backend.checkCalls).toBe(1)
    expect(backend.downloadCalls).toBe(0)
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
  })

  it('有效检查后才清理无效记录：版本过期/相同、安装包缺失/为空、版本不同、更新源无更新', async () => {
    const expiredDirectory = tempDir()
    const expiredFile = installerFile(expiredDirectory)
    const expired = createService({ directory: expiredDirectory, currentVersion: '2.0.0' })
    expired.store.write({ version: '2.0.0', downloadedFile: expiredFile })
    await expired.service.check()
    expect(expired.service.getState()).toEqual({ phase: 'up-to-date' })
    expect(expired.store.read()).toBeNull()

    const olderDirectory = tempDir()
    const older = createService({ directory: olderDirectory, currentVersion: '3.0.0' })
    older.backend.checkResponder = async () => ({ kind: 'not-available' })
    older.store.write({ version: '2.0.0', downloadedFile: installerFile(olderDirectory) })
    await older.service.check()
    expect(older.service.getState()).toEqual({ phase: 'up-to-date' })
    expect(older.store.read()).toBeNull()

    const missing = await offered()
    missing.store.write({ version: '2.0.0', downloadedFile: join(missing.directory, 'gone.exe') })
    await missing.service.check()
    expect(missing.service.getState()).toEqual({ phase: 'available', version: '2.0.0' })
    expect(missing.store.read()).toBeNull()

    const empty = await offered()
    const emptyFile = join(empty.directory, 'empty.exe')
    writeFileSync(emptyFile, '', 'utf8')
    empty.store.write({ version: '2.0.0', downloadedFile: emptyFile })
    await empty.service.check()
    expect(empty.service.getState()).toEqual({ phase: 'available', version: '2.0.0' })
    expect(empty.store.read()).toBeNull()

    const changed = await offered()
    changed.store.write({ version: '2.0.0', downloadedFile: installerFile(changed.directory) })
    changed.backend.checkResponder = async () => ({ kind: 'available', version: '3.0.0' })
    await changed.service.check()
    expect(changed.service.getState()).toEqual({ phase: 'available', version: '3.0.0' })
    expect(changed.store.read()).toBeNull()

    const noUpdate = createService()
    noUpdate.backend.checkResponder = async () => ({ kind: 'not-available' })
    noUpdate.store.write({ version: '2.0.0', downloadedFile: installerFile(noUpdate.directory) })
    await noUpdate.service.check()
    expect(noUpdate.service.getState()).toEqual({ phase: 'up-to-date' })
    expect(noUpdate.store.read()).toBeNull()
  })

  it('检查失败不清除好记录；下一次成功检查仍直接恢复 ready', async () => {
    const directory = tempDir()
    const store = new PendingUpdateStore(directory)
    const file = installerFile(directory)
    store.write({ version: '2.0.0', downloadedFile: file })
    const { service, backend } = createService({ directory, store })
    backend.checkResponder = async (call) => {
      if (call === 1) throw new Error('暂时无法连接更新服务器')
      return { kind: 'available', version: '2.0.0' }
    }

    await service.check()
    expect(service.getState()).toMatchObject({ phase: 'error', stage: 'check' })
    expect(store.read()).toEqual({ version: '2.0.0', downloadedFile: file })

    await service.retry()
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    expect(store.read()).toEqual({ version: '2.0.0', downloadedFile: file })
  })

  it('跨启动 ready 首次无风险安装：先让后端校验缓存，收到下载完成事件后才倒计时安装', async () => {
    const directory = tempDir()
    const store = new PendingUpdateStore(directory)
    const file = installerFile(directory)
    store.write({ version: '2.0.0', downloadedFile: file })
    const { service, backend, states } = createService({ directory, store })
    await service.check()
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })

    const gate = deferred<void>()
    backend.downloadResponder = () => gate.promise
    service.installReady()
    expect(backend.downloadCalls).toBe(1)
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
    expect(backend.installs).toEqual([])

    await vi.advanceTimersByTimeAsync(20_000)
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
    expect(backend.installs).toEqual([])

    backend.emitProgress(100)
    backend.emitDownloaded('2.0.0', file)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    expect(backend.installs).toEqual([])
    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    expect(states.filter((state) => state.phase === 'countdown')).toHaveLength(1)
    expect(store.read()).toEqual({ version: '2.0.0', downloadedFile: file })

    await vi.advanceTimersByTimeAsync(2000)
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
    expect(store.read()).toEqual({ version: '2.0.0', downloadedFile: file })
  })

  it('进程内已下载过的 ready 仍按 04/05 行为：重启并安装直接倒计时，不再调用后端下载', async () => {
    const { service, backend, store, directory } = await offered()
    const file = installerFile(directory)
    backend.downloadResponder = async () => {}
    service.confirm()
    backend.emitDownloaded('2.0.0', file)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    service.cancelCountdown()
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })

    service.installReady()
    expect(backend.downloadCalls).toBe(1)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    await vi.advanceTimersByTimeAsync(2000)
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
    expect(store.read()).toEqual({ version: '2.0.0', downloadedFile: file })
  })

  it('跨启动 ready 的缓存缺失/损坏时，首次点击安装已授权重新下载并更新记录', async () => {
    const directory = tempDir()
    const store = new PendingUpdateStore(directory)
    const stale = installerFile(directory, 'stale.exe')
    store.write({ version: '2.0.0', downloadedFile: stale })
    const { service, backend, states } = createService({ directory, store })
    await service.check()
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    unlinkSync(stale)

    const fresh = join(directory, 'fresh.exe')
    backend.downloadResponder = async () => {
      backend.emitProgress(50)
      writeFileSync(fresh, 'fresh installer payload', 'utf8')
      backend.emitDownloaded('2.0.0', fresh)
    }
    service.installReady()
    expect(backend.downloadCalls).toBe(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    expect(store.read()).toEqual({ version: '2.0.0', downloadedFile: fresh })
    expect(states.some((state) => state.phase === 'downloading' && state.percent === 50)).toBe(true)
    expect(backend.installs).toEqual([])

    await vi.advanceTimersByTimeAsync(2000)
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
  })

  it('与测试假后端联用：跨启动首次安装复用缓存不重走网络下载，缓存命中后仍按倒计时安装', async () => {
    const directory = tempDir()
    const cacheDir = join(directory, 'fake-update-cache')
    const log = join(directory, 'updates.log')
    const store = new PendingUpdateStore(directory)
    const env = {
      CMDPOWER_TEST_UPDATE_VERSION: '2.0.0',
      CMDPOWER_TEST_UPDATE_DOWNLOAD_MS: '0',
      CMDPOWER_TEST_UPDATE_DOWNLOAD_STEPS: '1',
      CMDPOWER_TEST_UPDATE_LOG: log,
    }
    const firstBackend = createFakeUpdateBackend(env, { cacheDir })
    const first = new UpdateService({
      backend: firstBackend,
      autoUpdateEnabled: true,
      pendingStore: store,
      currentVersion: '0.1.0',
      countdownSeconds: 2,
      onState: () => {},
    })
    await first.check()
    expect(first.getState()).toEqual({ phase: 'available', version: '2.0.0' })
    first.confirm()
    await vi.advanceTimersByTimeAsync(0)
    expect(first.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    first.cancelCountdown()
    first.dispose()
    const saved = store.read()
    expect(saved?.version).toBe('2.0.0')
    expect(saved?.downloadedFile).toBe(join(cacheDir, 'cmdpower-fake-update-2.0.0.exe'))

    const secondStates: UpdateState[] = []
    const second = new UpdateService({
      backend: createFakeUpdateBackend(env, { cacheDir }),
      autoUpdateEnabled: true,
      pendingStore: store,
      currentVersion: '0.1.0',
      countdownSeconds: 2,
      onState: (state) => secondStates.push(state),
    })
    await second.check()
    expect(second.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    second.installReady()
    await vi.advanceTimersByTimeAsync(0)
    expect(second.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    await vi.advanceTimersByTimeAsync(2000)
    expect(second.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    expect(secondStates.some((state) => state.phase === 'downloading')).toBe(true)
    const entries = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { op: string })
    expect(entries.filter((entry) => entry.op === 'download-start')).toHaveLength(1)
    expect(entries.filter((entry) => entry.op === 'download-done')).toHaveLength(1)
    expect(entries.filter((entry) => entry.op === 'cache-hit')).toHaveLength(1)
    expect(entries.filter((entry) => entry.op === 'install')).toHaveLength(1)
    second.dispose()
  })

  it('跨启动 ready 遇风险先 safety(install) 且不预先下载；安全确认后先装载缓存，事件回来直接安装不倒计时', async () => {
    const directory = tempDir()
    const store = new PendingUpdateStore(directory)
    const file = installerFile(directory)
    store.write({ version: '2.0.0', downloadedFile: file })
    const { service, backend, states } = createService({ directory, store, countdownSeconds: 30 })
    await service.check()
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    service.setBlockers({ connectedTerminals: 1, unsavedDrafts: 0 })

    service.installReady()
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })
    expect(backend.downloadCalls).toBe(0)
    expect(backend.installs).toEqual([])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })
    expect(backend.downloadCalls).toBe(0)

    const gate = deferred<void>()
    backend.downloadResponder = () => gate.promise
    service.confirmSafety()
    expect(backend.downloadCalls).toBe(1)
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
    expect(backend.installs).toEqual([])

    await vi.advanceTimersByTimeAsync(60_000)
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
    expect(backend.installs).toEqual([])

    backend.emitDownloaded('2.0.0', file)
    expect(service.getState()).toEqual({ phase: 'installing', version: '2.0.0' })
    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(backend.installs).toHaveLength(1)
    expect(states.some((state) => state.phase === 'countdown')).toBe(false)
    expect(states.filter((state) => state.phase === 'safety')).toHaveLength(1)
    expect(store.read()).toEqual({ version: '2.0.0', downloadedFile: file })
  })

  it('hydration 中关闭自动更新：下载继续但完成后回到 ready 不安装，记录保留；之后手动安装直接倒计时', async () => {
    const directory = tempDir()
    const store = new PendingUpdateStore(directory)
    const file = installerFile(directory)
    store.write({ version: '2.0.0', downloadedFile: file })
    const { service, backend } = createService({ directory, store })
    await service.check()
    backend.downloadResponder = async () => {}
    service.installReady()
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
    service.setAutoUpdateEnabled(false)
    expect(service.getState()).toEqual({ phase: 'downloading', version: '2.0.0', percent: 0 })
    backend.emitProgress(80)
    backend.emitDownloaded('2.0.0', file)
    expect(service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(backend.installs).toEqual([])
    expect(store.read()).toEqual({ version: '2.0.0', downloadedFile: file })

    service.installReady()
    expect(backend.downloadCalls).toBe(1)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    await vi.advanceTimersByTimeAsync(2000)
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
    expect(store.read()).toEqual({ version: '2.0.0', downloadedFile: file })
  })

  it('hydration 下载失败进入 error(download) 且不安装、清理坏记录；重试下载成功后恢复倒计时并重写记录', async () => {
    const directory = tempDir()
    const store = new PendingUpdateStore(directory)
    const stale = installerFile(directory, 'stale.exe')
    store.write({ version: '2.0.0', downloadedFile: stale })
    const { service, backend } = createService({ directory, store })
    await service.check()
    backend.downloadResponder = async () => {
      const error = new Error('缓存校验失败且无法重新下载')
      backend.emitError(error)
      throw error
    }
    service.installReady()
    await vi.advanceTimersByTimeAsync(0)
    expect(service.getState()).toEqual({
      phase: 'error',
      stage: 'download',
      code: 'E_UPDATE_UNKNOWN',
      version: '2.0.0',
    })
    expect(backend.installs).toEqual([])
    expect(store.read()).toBeNull()

    const fresh = join(directory, 'fresh.exe')
    backend.downloadResponder = async () => {
      writeFileSync(fresh, 'fresh installer payload', 'utf8')
      backend.emitDownloaded('2.0.0', fresh)
    }
    await service.retry()
    expect(backend.downloadCalls).toBe(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    expect(store.read()).toEqual({ version: '2.0.0', downloadedFile: fresh })
    await vi.advanceTimersByTimeAsync(2000)
    expect(backend.installs).toEqual([{ silent: true, runAfter: true }])
  })

  it('取消倒计时、关闭自动更新、安全框稍后与普通退出都不删除待安装记录，也不调用安装', async () => {
    const cancelled = await offered()
    const firstFile = installerFile(cancelled.directory)
    cancelled.backend.downloadResponder = async () => {}
    cancelled.service.confirm()
    cancelled.backend.emitDownloaded('2.0.0', firstFile)
    expect(cancelled.service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 2 })
    cancelled.service.cancelCountdown()
    expect(cancelled.store.read()).toEqual({ version: '2.0.0', downloadedFile: firstFile })
    cancelled.service.setAutoUpdateEnabled(false)
    cancelled.service.setAutoUpdateEnabled(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(cancelled.service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    expect(cancelled.backend.installs).toEqual([])
    expect(cancelled.store.read()).toEqual({ version: '2.0.0', downloadedFile: firstFile })

    const blocked = await offered()
    const secondFile = installerFile(blocked.directory)
    blocked.backend.downloadResponder = async () => {}
    blocked.service.confirm()
    blocked.backend.emitDownloaded('2.0.0', secondFile)
    blocked.service.setBlockers({ connectedTerminals: 0, unsavedDrafts: 1 })
    expect(blocked.service.getState()).toEqual({ phase: 'safety', version: '2.0.0', next: 'install' })
    blocked.service.later()
    expect(blocked.service.getState()).toEqual({ phase: 'ready', version: '2.0.0' })
    expect(blocked.store.read()).toEqual({ version: '2.0.0', downloadedFile: secondFile })

    const exited = await offered()
    const thirdFile = installerFile(exited.directory)
    exited.backend.downloadResponder = async () => {}
    exited.service.confirm()
    exited.backend.emitDownloaded('2.0.0', thirdFile)
    exited.service.dispose()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(exited.backend.installs).toEqual([])
    expect(exited.store.read()).toEqual({ version: '2.0.0', downloadedFile: thirdFile })
  })

  it('安装调用时不提前删记录；安装启动失败保留待安装并可直接重试，成功安装后的新版本启动清理旧记录', async () => {
    const directory = tempDir()
    const store = new PendingUpdateStore(directory)
    const file = installerFile(directory)
    const { service, backend } = await offered({ directory, store, countdownSeconds: 1 })
    let failInstall = true
    backend.installResponder = () => {
      if (failInstall) throw new Error('安装器启动失败')
    }
    backend.downloadResponder = async () => {}
    service.confirm()
    backend.emitDownloaded('2.0.0', file)
    await vi.advanceTimersByTimeAsync(1000)
    expect(service.getState()).toEqual({
      phase: 'error',
      stage: 'install',
      code: 'E_UPDATE_UNKNOWN',
      version: '2.0.0',
    })
    expect(backend.installs).toHaveLength(1)
    expect(store.read()).toEqual({ version: '2.0.0', downloadedFile: file })

    failInstall = false
    await service.retry()
    expect(service.getState()).toEqual({ phase: 'countdown', version: '2.0.0', seconds: 1 })
    expect(backend.downloadCalls).toBe(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(backend.installs).toHaveLength(2)
    expect(store.read()).toEqual({ version: '2.0.0', downloadedFile: file })

    const upgraded = createService({ directory, store, currentVersion: '2.0.0' })
    upgraded.backend.checkResponder = async () => ({ kind: 'available', version: '2.0.0' })
    await upgraded.service.check()
    expect(upgraded.service.getState()).toEqual({ phase: 'up-to-date' })
    expect(store.read()).toBeNull()
    expect(upgraded.backend.downloadCalls).toBe(0)
    expect(upgraded.backend.installs).toEqual([])
  })

  it('下载失败不写入也不保留坏记录；后续手动检查回到可用更新而不是待安装', async () => {
    const directory = tempDir()
    const store = new PendingUpdateStore(directory)
    const { service, backend } = await offered({ directory, store })
    backend.downloadResponder = async () => {
      const error = new Error('下载中断')
      backend.emitError(error)
      throw error
    }
    service.confirm()
    await vi.advanceTimersByTimeAsync(0)
    expect(service.getState()).toMatchObject({ phase: 'error', stage: 'download', version: '2.0.0' })
    expect(store.read()).toBeNull()

    backend.checkResponder = async () => ({ kind: 'available', version: '2.0.0' })
    await service.check()
    expect(service.getState()).toEqual({ phase: 'available', version: '2.0.0' })
    expect(store.read()).toBeNull()
  })
})
