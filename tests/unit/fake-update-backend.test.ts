import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createFakeUpdateBackend,
  fakeUpdateCountdownSeconds,
  fakeUpdateTiming,
} from '../../src/main/updates/fake-backend'
import { DEFAULT_CHECK_INTERVAL_MS, DEFAULT_COUNTDOWN_SECONDS } from '../../src/main/updates/service'

const directories: string[] = []

type LogEntry = {
  op: string
  index?: number
  outcome?: string
  version?: string
  percent?: number
  silent?: boolean
  runAfter?: boolean
  downloadedFile?: string
}

function tempLog(): string {
  const directory = mkdtempSync(join(tmpdir(), 'cmdpower-fake-update-'))
  directories.push(directory)
  return join(directory, 'updates.log')
}

function readEntries(log: string): LogEntry[] {
  return readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as LogEntry)
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('测试假更新后端', () => {
  it('默认返回 9.9.9；version=none 返回无新版；每次检查都写入操作日志', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'cmdpower-fake-update-'))
    directories.push(directory)
    const log = join(directory, 'updates.log')

    await expect(createFakeUpdateBackend({ CMDPOWER_TEST_UPDATE_LOG: log }).checkForUpdates()).resolves.toEqual({
      kind: 'available',
      version: '9.9.9',
    })
    await expect(
      createFakeUpdateBackend({
        CMDPOWER_TEST_UPDATE_VERSION: 'none',
        CMDPOWER_TEST_UPDATE_LOG: log,
      }).checkForUpdates(),
    ).resolves.toEqual({ kind: 'not-available' })

    const lines = readFileSync(log, 'utf8').trim().split('\n')
    expect(lines.map((line) => (JSON.parse(line) as { op: string }).op)).toEqual(['check', 'check'])
  })

  it('FAIL_CHECKS 控制前几次失败，之后按指定稳定版本成功', async () => {
    const backend = createFakeUpdateBackend({
      CMDPOWER_TEST_UPDATE_VERSION: '2.0.0',
      CMDPOWER_TEST_UPDATE_FAIL_CHECKS: '1',
    })
    await expect(backend.checkForUpdates()).rejects.toThrow('模拟更新检查失败')
    await expect(backend.checkForUpdates()).resolves.toEqual({ kind: 'available', version: '2.0.0' })
  })

  it('FAIL_CHECK_INDEX 只让指定那一次检查失败，用于待处理期间静默检查失败后恢复', async () => {
    const backend = createFakeUpdateBackend({
      CMDPOWER_TEST_UPDATE_VERSION: '2.0.0',
      CMDPOWER_TEST_UPDATE_FAIL_CHECK_INDEX: '2',
    })
    await expect(backend.checkForUpdates()).resolves.toEqual({ kind: 'available', version: '2.0.0' })
    await expect(backend.checkForUpdates()).rejects.toThrow('模拟更新检查失败')
    await expect(backend.checkForUpdates()).resolves.toEqual({ kind: 'available', version: '2.0.0' })
  })

  it('假模式默认首检 100ms、周期 4h，可由环境变量覆盖；非法值回落默认', () => {
    expect(fakeUpdateTiming({})).toEqual({ firstCheckDelayMs: 100, intervalMs: DEFAULT_CHECK_INTERVAL_MS })
    expect(
      fakeUpdateTiming({
        CMDPOWER_TEST_UPDATE_FIRST_DELAY_MS: '250',
        CMDPOWER_TEST_UPDATE_INTERVAL_MS: '400',
      }),
    ).toEqual({ firstCheckDelayMs: 250, intervalMs: 400 })
    expect(fakeUpdateTiming({ CMDPOWER_TEST_UPDATE_FIRST_DELAY_MS: 'bad' })).toEqual({
      firstCheckDelayMs: 100,
      intervalMs: DEFAULT_CHECK_INTERVAL_MS,
    })
  })

  it('DOWNLOAD_STEPS 驱动从 1 到 100 的进度并以 downloaded 结束，日志可核对', async () => {
    const log = tempLog()
    const backend = createFakeUpdateBackend({
      CMDPOWER_TEST_UPDATE_LOG: log,
      CMDPOWER_TEST_UPDATE_DOWNLOAD_MS: '0',
      CMDPOWER_TEST_UPDATE_DOWNLOAD_STEPS: '4',
    }, { cacheDir: dirname(log) })
    const percents: number[] = []
    const downloaded: { version: string; downloadedFile: string }[] = []
    const offProgress = backend.onProgress((percent) => percents.push(percent))
    const offDownloaded = backend.onDownloaded((info) => downloaded.push(info))

    await expect(backend.downloadUpdate()).resolves.toBeUndefined()
    expect(percents).toEqual([25, 50, 75, 100])
    expect(downloaded).toHaveLength(1)
    expect(downloaded[0]).toMatchObject({ version: '9.9.9' })
    const placeholder = downloaded[0]!.downloadedFile
    expect(placeholder).not.toBe('')
    expect(readFileSync(placeholder, 'utf8').length).toBeGreaterThan(0)
    expect(readEntries(log)).toMatchObject([
      { op: 'download-start', index: 1, version: '9.9.9' },
      { op: 'progress', index: 1, percent: 25, version: '9.9.9' },
      { op: 'progress', index: 1, percent: 50, version: '9.9.9' },
      { op: 'progress', index: 1, percent: 75, version: '9.9.9' },
      { op: 'progress', index: 1, percent: 100, version: '9.9.9' },
      { op: 'download-done', index: 1, version: '9.9.9', downloadedFile: placeholder },
    ])

    offProgress()
    offDownloaded()
    percents.length = 0
    downloaded.length = 0
    await backend.downloadUpdate()
    expect(percents).toEqual([])
    expect(downloaded).toEqual([])
  })

  it('FAIL_DOWNLOADS 控制前几次失败：同时 emit error 与 reject，之后重试成功', async () => {
    const log = tempLog()
    const backend = createFakeUpdateBackend({
      CMDPOWER_TEST_UPDATE_LOG: log,
      CMDPOWER_TEST_UPDATE_DOWNLOAD_MS: '0',
      CMDPOWER_TEST_UPDATE_DOWNLOAD_STEPS: '2',
      CMDPOWER_TEST_UPDATE_FAIL_DOWNLOADS: '1',
    })
    const errors: unknown[] = []
    backend.onError((error) => errors.push(error))

    await expect(backend.downloadUpdate()).rejects.toThrow('模拟更新下载失败')
    expect(errors).toHaveLength(1)
    await expect(backend.downloadUpdate()).resolves.toBeUndefined()
    expect(errors).toHaveLength(1)

    const entries = readEntries(log)
    expect(entries.filter((entry) => entry.op === 'download-start')).toHaveLength(2)
    expect(entries.filter((entry) => entry.op === 'download-fail')).toHaveLength(1)
    expect(entries.filter((entry) => entry.op === 'download-done')).toHaveLength(1)
  })

  it('quitAndInstall 只记录静默与自启参数、不退出；FAIL_INSTALLS 前几次用 error 事件报告', () => {
    const log = tempLog()
    const backend = createFakeUpdateBackend({
      CMDPOWER_TEST_UPDATE_LOG: log,
      CMDPOWER_TEST_UPDATE_VERSION: '2.0.0',
      CMDPOWER_TEST_UPDATE_FAIL_INSTALLS: '1',
    })
    const errors: unknown[] = []
    backend.onError((error) => errors.push(error))

    backend.quitAndInstall(true, true)
    expect(errors).toHaveLength(1)
    backend.quitAndInstall(true, true)
    expect(errors).toHaveLength(1)
    expect(readEntries(log)).toEqual([
      { op: 'install', index: 1, version: '2.0.0', silent: true, runAfter: true, outcome: 'error' },
      { op: 'install', index: 2, version: '2.0.0', silent: true, runAfter: true, outcome: 'ok' },
    ])
  })

  it('假环境倒计时秒数可覆盖，业务默认仍为 10 秒；非法值回落', () => {
    expect(DEFAULT_COUNTDOWN_SECONDS).toBe(10)
    expect(fakeUpdateCountdownSeconds({})).toBe(DEFAULT_COUNTDOWN_SECONDS)
    expect(fakeUpdateCountdownSeconds({ CMDPOWER_TEST_UPDATE_COUNTDOWN_SECONDS: '3' })).toBe(3)
    for (const bad of ['0', '-2', '1.5', 'x', '']) {
      expect(fakeUpdateCountdownSeconds({ CMDPOWER_TEST_UPDATE_COUNTDOWN_SECONDS: bad })).toBe(
        DEFAULT_COUNTDOWN_SECONDS,
      )
    }
  })

  it('成功下载在可跨进程保留的缓存目录写入非空占位文件并上报路径', () => {
    const directory = mkdtempSync(join(tmpdir(), 'cmdpower-fake-update-cache-'))
    directories.push(directory)
    const backend = createFakeUpdateBackend(
      { CMDPOWER_TEST_UPDATE_VERSION: '2.0.0', CMDPOWER_TEST_UPDATE_DOWNLOAD_MS: '0', CMDPOWER_TEST_UPDATE_DOWNLOAD_STEPS: '1' },
      { cacheDir: directory },
    )
    const downloaded: { version: string; downloadedFile: string }[] = []
    backend.onDownloaded((info) => downloaded.push(info))
    return backend.downloadUpdate().then(() => {
      expect(downloaded).toHaveLength(1)
      const file = downloaded[0]!.downloadedFile
      expect(file.startsWith(directory)).toBe(true)
      expect(existsSync(file)).toBe(true)
      expect(readFileSync(file, 'utf8').length).toBeGreaterThan(0)
    })
  })

  it('同一缓存跨实例视为命中：第二次只发下载完成事件并记录 cache-hit，不重新走网络下载步骤', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'cmdpower-fake-update-cache-'))
    directories.push(directory)
    const log = join(directory, 'updates.log')
    const env = {
      CMDPOWER_TEST_UPDATE_LOG: log,
      CMDPOWER_TEST_UPDATE_DOWNLOAD_MS: '0',
      CMDPOWER_TEST_UPDATE_DOWNLOAD_STEPS: '4',
    }
    const first = createFakeUpdateBackend(env, { cacheDir: directory })
    const firstDownloaded: { version: string; downloadedFile: string }[] = []
    first.onDownloaded((info) => firstDownloaded.push(info))
    await first.downloadUpdate()
    const file = firstDownloaded[0]!.downloadedFile
    expect(readEntries(log).filter((entry) => entry.op === 'download-start')).toHaveLength(1)

    const second = createFakeUpdateBackend(env, { cacheDir: directory })
    const secondDownloaded: { version: string; downloadedFile: string }[] = []
    second.onDownloaded((info) => secondDownloaded.push(info))
    await second.downloadUpdate()
    expect(secondDownloaded).toEqual([{ version: '9.9.9', downloadedFile: file }])
    const entries = readEntries(log)
    expect(entries.filter((entry) => entry.op === 'download-start')).toHaveLength(1)
    expect(entries.filter((entry) => entry.op === 'progress')).toHaveLength(4)
    expect(entries.filter((entry) => entry.op === 'download-done')).toHaveLength(1)
    expect(entries.filter((entry) => entry.op === 'cache-hit')).toMatchObject([
      { op: 'cache-hit', version: '9.9.9', downloadedFile: file },
    ])
  })

  it('缓存文件为空或版本不同视为缺失：重新走完整下载并覆盖成有效占位文件', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'cmdpower-fake-update-cache-'))
    directories.push(directory)
    const log = join(directory, 'updates.log')
    const env = {
      CMDPOWER_TEST_UPDATE_LOG: log,
      CMDPOWER_TEST_UPDATE_DOWNLOAD_MS: '0',
      CMDPOWER_TEST_UPDATE_DOWNLOAD_STEPS: '2',
    }
    const probe = createFakeUpdateBackend(env, { cacheDir: directory })
    const initial: { version: string; downloadedFile: string }[] = []
    probe.onDownloaded((info) => initial.push(info))
    await probe.downloadUpdate()
    const file = initial[0]!.downloadedFile
    writeFileSync(file, '', 'utf8')

    const recovering = createFakeUpdateBackend(env, { cacheDir: directory })
    const recovered: { version: string; downloadedFile: string }[] = []
    recovering.onDownloaded((info) => recovered.push(info))
    await recovering.downloadUpdate()
    expect(recovered).toEqual([{ version: '9.9.9', downloadedFile: file }])
    expect(readFileSync(file, 'utf8').length).toBeGreaterThan(0)
    expect(readEntries(log).filter((entry) => entry.op === 'download-start')).toHaveLength(2)
    expect(readEntries(log).filter((entry) => entry.op === 'cache-hit')).toHaveLength(0)

    const otherVersion = createFakeUpdateBackend(
      { ...env, CMDPOWER_TEST_UPDATE_VERSION: '2.0.0' },
      { cacheDir: directory },
    )
    const changed: { version: string; downloadedFile: string }[] = []
    otherVersion.onDownloaded((info) => changed.push(info))
    await otherVersion.downloadUpdate()
    expect(changed[0]!.version).toBe('2.0.0')
    expect(changed[0]!.downloadedFile).not.toBe(file)
    expect(existsSync(changed[0]!.downloadedFile)).toBe(true)
  })
})
