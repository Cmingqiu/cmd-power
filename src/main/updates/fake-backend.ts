import { appendFileSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  UpdateBackend,
  UpdateCheckOutcome,
  UpdateDownloadedListener,
  UpdateErrorListener,
  UpdateProgressListener,
} from './backend'
import { DEFAULT_CHECK_INTERVAL_MS, DEFAULT_COUNTDOWN_SECONDS } from './service'

const FAKE_FIRST_CHECK_DELAY_MS = 100
const FAKE_DOWNLOAD_MS = 600
const FAKE_DOWNLOAD_STEPS = 4
export const FAKE_UPDATE_VERSION = '9.9.9'

export type FakeUpdateBackendOptions = {
  /** 跨进程保留占位安装包的目录；主进程传 userData 下的固定目录，单测可传临时目录。 */
  cacheDir?: string
}

function nonNegativeInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback
  const value = Number(raw)
  return Number.isInteger(value) && value >= 0 ? value : fallback
}

function appendLog(logPath: string | undefined, entry: Record<string, unknown>): void {
  if (!logPath) return
  try {
    appendFileSync(logPath, `${JSON.stringify(entry)}\n`, 'utf8')
  } catch {
    // 测试日志写失败不影响更新流程本身。
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function placeholderFile(cacheDir: string, version: string): string {
  const safeVersion = version.replace(/[^0-9A-Za-z._-]/g, '_') || 'unknown'
  return join(cacheDir, `cmdpower-fake-update-${safeVersion}.exe`)
}

function isUsableFile(path: string): boolean {
  try {
    const stats = statSync(path)
    return stats.isFile() && stats.size > 0
  } catch {
    return false
  }
}

/** 假模式的计时缩短到可测范围；可由仅测试环境变量覆盖，业务默认值仍在 service 中。 */
export function fakeUpdateTiming(env: NodeJS.ProcessEnv): { firstCheckDelayMs: number; intervalMs: number } {
  return {
    firstCheckDelayMs: nonNegativeInt(env['CMDPOWER_TEST_UPDATE_FIRST_DELAY_MS'], FAKE_FIRST_CHECK_DELAY_MS),
    intervalMs: nonNegativeInt(env['CMDPOWER_TEST_UPDATE_INTERVAL_MS'], DEFAULT_CHECK_INTERVAL_MS),
  }
}

/** 仅假后端环境可缩短倒计时；业务默认 10 秒不变，非法覆盖值回落默认。 */
export function fakeUpdateCountdownSeconds(env: NodeJS.ProcessEnv): number {
  const raw = env['CMDPOWER_TEST_UPDATE_COUNTDOWN_SECONDS']
  if (raw === undefined) return DEFAULT_COUNTDOWN_SECONDS
  const value = Number(raw)
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_COUNTDOWN_SECONDS
}

/**
 * 仅测试环境启用的假更新后端：不发真实网络请求，按环境变量给出检查结果；
 * 可把每次检查、下载进度与安装调用写入 CMDPOWER_TEST_UPDATE_LOG，便于 E2E 证明行为。
 * 安装只记录参数，不真正退出或启动安装器；失败以与 electron-updater 相同的 error 事件报告。
 */
export function createFakeUpdateBackend(
  env: NodeJS.ProcessEnv = process.env,
  options: FakeUpdateBackendOptions = {},
): UpdateBackend {
  const version = env['CMDPOWER_TEST_UPDATE_VERSION']?.trim() || FAKE_UPDATE_VERSION
  const failChecks = nonNegativeInt(env['CMDPOWER_TEST_UPDATE_FAIL_CHECKS'], 0)
  const failCheckIndex = nonNegativeInt(env['CMDPOWER_TEST_UPDATE_FAIL_CHECK_INDEX'], 0)
  const failDownloads = nonNegativeInt(env['CMDPOWER_TEST_UPDATE_FAIL_DOWNLOADS'], 0)
  const failInstalls = nonNegativeInt(env['CMDPOWER_TEST_UPDATE_FAIL_INSTALLS'], 0)
  const delayMs = nonNegativeInt(env['CMDPOWER_TEST_UPDATE_CHECK_DELAY_MS'], 0)
  const downloadMs = nonNegativeInt(env['CMDPOWER_TEST_UPDATE_DOWNLOAD_MS'], FAKE_DOWNLOAD_MS)
  const downloadSteps = Math.max(
    1,
    nonNegativeInt(env['CMDPOWER_TEST_UPDATE_DOWNLOAD_STEPS'], FAKE_DOWNLOAD_STEPS),
  )
  const logPath = env['CMDPOWER_TEST_UPDATE_LOG']
  const cacheDir =
    options.cacheDir ??
    env['CMDPOWER_TEST_UPDATE_CACHE_DIR']?.trim() ??
    mkdtempSync(join(tmpdir(), 'cmdpower-fake-update-cache-'))
  const downloadedFile = placeholderFile(cacheDir, version)
  const progressListeners = new Set<UpdateProgressListener>()
  const downloadedListeners = new Set<UpdateDownloadedListener>()
  const errorListeners = new Set<UpdateErrorListener>()
  let checks = 0
  let downloads = 0
  let installs = 0

  const log = (entry: Record<string, unknown>): void => appendLog(logPath, entry)
  const emitError = (error: unknown): void => {
    for (const listener of [...errorListeners]) listener(error)
  }

  return {
    async checkForUpdates(): Promise<UpdateCheckOutcome> {
      checks += 1
      const fails = checks <= failChecks || checks === failCheckIndex
      const outcome = fails ? 'error' : version === 'none' ? 'up-to-date' : 'available'
      log({ op: 'check', index: checks, outcome, ...(outcome === 'available' ? { version } : {}) })
      if (delayMs > 0) await sleep(delayMs)
      if (fails) throw new Error('模拟更新检查失败：无法连接更新服务器')
      if (version === 'none') return { kind: 'not-available' }
      return { kind: 'available', version }
    },
    async downloadUpdate(): Promise<void> {
      downloads += 1
      const attempt = downloads
      // 模拟 electron-updater 6.8.11：本机缓存有效时直接完成，不重新走网络下载步骤。
      if (isUsableFile(downloadedFile)) {
        log({ op: 'cache-hit', index: attempt, version, downloadedFile })
        for (const listener of [...downloadedListeners]) listener({ version, downloadedFile })
        return
      }
      log({ op: 'download-start', index: attempt, version })
      const perStepMs = downloadMs / downloadSteps
      for (let step = 1; step <= downloadSteps; step++) {
        if (perStepMs > 0) await sleep(perStepMs)
        const percent = Math.round((100 * step) / downloadSteps)
        log({ op: 'progress', index: attempt, version, percent })
        for (const listener of [...progressListeners]) listener(percent)
        if (attempt <= failDownloads && step >= Math.ceil(downloadSteps / 2)) {
          log({ op: 'download-fail', index: attempt, version, percent })
          const error = new Error('模拟更新下载失败：连接中断')
          emitError(error)
          throw error
        }
      }
      try {
        mkdirSync(cacheDir, { recursive: true })
        writeFileSync(downloadedFile, `cmdpower fake installer ${version}\n`, 'utf8')
      } catch {
        log({ op: 'download-fail', index: attempt, version })
        const error = new Error('模拟更新下载失败：无法写入安装包')
        emitError(error)
        throw error
      }
      log({ op: 'download-done', index: attempt, version, downloadedFile })
      for (const listener of [...downloadedListeners]) listener({ version, downloadedFile })
    },
    quitAndInstall(silent: boolean, runAfter: boolean): void {
      installs += 1
      const failed = installs <= failInstalls
      log({ op: 'install', index: installs, version, silent, runAfter, outcome: failed ? 'error' : 'ok' })
      if (failed) emitError(new Error('模拟安装启动失败：无法启动安装程序'))
    },
    onProgress(listener: UpdateProgressListener): () => void {
      progressListeners.add(listener)
      return () => {
        progressListeners.delete(listener)
      }
    },
    onDownloaded(listener: UpdateDownloadedListener): () => void {
      downloadedListeners.add(listener)
      return () => {
        downloadedListeners.delete(listener)
      }
    },
    onError(listener: UpdateErrorListener): () => void {
      errorListeners.add(listener)
      return () => {
        errorListeners.delete(listener)
      }
    },
  }
}
