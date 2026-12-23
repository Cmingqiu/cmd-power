import { statSync } from 'node:fs'
import type { UpdateBlockers, UpdateState } from '../../shared/ipc'
import type { UpdateBackend, UpdateCheckOutcome } from './backend'
import { classifyUpdateError } from './error'
import type { PendingUpdate, PendingUpdateStoreLike } from './pending-store'

export const DEFAULT_FIRST_CHECK_DELAY_MS = 5000
export const DEFAULT_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000
export const DEFAULT_COUNTDOWN_SECONDS = 10

function sanitizeCount(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
}

type VersionTriple = [number, number, number]

function versionTriple(version: string): VersionTriple | null {
  const withoutBuild = version.split('+', 1)[0]?.replace(/^v/, '') ?? ''
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(withoutBuild)
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function compareTriples(left: VersionTriple, right: VersionTriple): number {
  for (let index = 0; index < 3; index++) {
    const difference = left[index]! - right[index]!
    if (difference !== 0) return difference
  }
  return 0
}

function normalizedVersion(version: string): string {
  return version.split('+', 1)[0]?.replace(/^v/, '') ?? ''
}

/** 当前应用版本可能带预发布后缀，只比较开头的三段数字。 */
function currentVersionTriple(version: string): VersionTriple | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version)
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function isNewerThanCurrent(version: string, currentVersion: string): boolean {
  const candidate = versionTriple(version)
  if (!candidate) return false
  const current = currentVersionTriple(currentVersion)
  return current === null || compareTriples(candidate, current) > 0
}

function isUsableInstallerFile(path: string): boolean {
  try {
    const stats = statSync(path)
    return stats.isFile() && stats.size > 0
  } catch {
    return false
  }
}

/** 只接受正式稳定版：带预发布后缀（-beta/-rc）的版本不进入可用更新。 */
export function isStableVersion(version: string): boolean {
  return versionTriple(version) !== null
}

type UpdateCheckMode = 'manual' | 'auto'

type InFlightCheck = {
  mode: UpdateCheckMode
  /** 待处理期间的自动检查不改变可见状态；这类检查不该吞掉已显示的用户动作。 */
  silent: boolean
  startedState: UpdateState
}

/**
 * 本次更新的授权意图，只有用户会推进它：
 * - none：尚未授权或已撤销；
 * - normal：一次确认后授权下载，完成后按最新安全计数决定倒计时或安全确认；
 * - safety-confirmed：安全确认框里的再次明确确认，下载完成后直接安装，不再倒计时或确认。
 */
type UpdateAuthorization = 'none' | 'normal' | 'safety-confirmed'

export type UpdateServiceOptions = {
  backend: UpdateBackend
  autoUpdateEnabled: boolean
  onState: (state: UpdateState) => void
  firstCheckDelayMs?: number
  intervalMs?: number
  countdownSeconds?: number
  /** 安装启动前的既有退出前落盘流程；失败时与普通退出一致，仍继续安装。 */
  beforeInstall?: () => Promise<void> | void
  /** 跨启动的已下载待安装记录；未注入时只保留进程内的 ready 行为。 */
  pendingStore?: PendingUpdateStoreLike
  /** 当前应用版本，用于判定待安装记录是否已过期；默认 0.0.0（没有版本信息时接受任何稳定版）。 */
  currentVersion?: string
}

/** 检查/更新流程编排。不 import Electron，时钟与后端均由外部注入。 */
export class UpdateService {
  private state: UpdateState = { phase: 'idle' }
  private autoUpdateEnabled: boolean
  private started = false
  private disposed = false
  private firstTimer: ReturnType<typeof setTimeout> | undefined
  private intervalTimer: ReturnType<typeof setInterval> | undefined
  private countdownTimer: ReturnType<typeof setInterval> | undefined
  private readonly firstCheckDelayMs: number
  private readonly intervalMs: number
  private readonly countdownSeconds: number
  private readonly currentVersion: string
  private readonly unsubscribe: (() => void)[] = []
  private downloadToken = 0
  private installToken = 0
  private checkInFlight: InFlightCheck | null = null
  /** 确认更新/手动安装授予本次下载、安装与重启；关闭自动更新与安全例外会撤销它。 */
  private authorization: UpdateAuthorization = 'none'
  /** 本进程里真正收到过下载完成事件的版本；跨启动恢复的 ready 还没有这个标记，安装前必须先让后端装载缓存。 */
  private downloadedVersion: string | null = null
  /** 渲染层上报的最新工作现场计数；主进程只在关键节点读取，不据此清空当前状态。 */
  private blockers: UpdateBlockers = { connectedTerminals: 0, unsavedDrafts: 0 }

  constructor(private readonly options: UpdateServiceOptions) {
    this.autoUpdateEnabled = options.autoUpdateEnabled
    this.firstCheckDelayMs = options.firstCheckDelayMs ?? DEFAULT_FIRST_CHECK_DELAY_MS
    this.intervalMs = options.intervalMs ?? DEFAULT_CHECK_INTERVAL_MS
    this.currentVersion = options.currentVersion ?? '0.0.0'
    const countdownSeconds = options.countdownSeconds ?? DEFAULT_COUNTDOWN_SECONDS
    this.countdownSeconds =
      Number.isFinite(countdownSeconds) && countdownSeconds > 0 ? Math.floor(countdownSeconds) : DEFAULT_COUNTDOWN_SECONDS
    this.unsubscribe.push(
      options.backend.onProgress((percent) => this.handleProgress(percent)),
      options.backend.onDownloaded((info) => this.handleDownloaded(info.version, info.downloadedFile)),
      options.backend.onError((error) => this.handleBackendError(error)),
    )
  }

  getState(): UpdateState {
    return this.state
  }

  /** 手动检查：不受自动更新开关限制；忙碌中（含检查在途）忽略，ready 也可刷新更新源结果。 */
  async check(): Promise<void> {
    if (this.disposed || this.isBusy()) return
    await this.runCheck('manual')
  }

  /** 一次确认即授权下载、安装与重启；只在 available 有效，重复动作安全忽略。 */
  confirm(): void {
    if (this.disposed || this.state.phase !== 'available') return
    if (this.hasBlockers()) {
      this.requireSafety(this.state.version, 'download')
      return
    }
    this.authorization = 'normal'
    this.startDownload(this.state.version)
  }

  /** 安全确认框里的明确确认：授权下载或直接安装；之后计数变化不再重复确认。 */
  confirmSafety(): void {
    if (this.disposed || this.state.phase !== 'safety') return
    const { version, next } = this.state
    this.authorization = 'safety-confirmed'
    if (next === 'download') {
      this.startDownload(version)
      return
    }
    this.clearCountdownTimer()
    if (!this.hasDownloadedInProcess(version)) {
      // 跨启动恢复的 ready 尚未把缓存挂到 electron-updater helper 上：先校验/重下，完成后直接安装。
      this.startDownload(version)
      return
    }
    void this.installNow(version)
  }

  setBlockers(blockers: UpdateBlockers): void {
    this.blockers = {
      connectedTerminals: sanitizeCount(blockers.connectedTerminals),
      unsavedDrafts: sanitizeCount(blockers.unsavedDrafts),
    }
    if (this.state.phase === 'countdown' && this.hasBlockers()) {
      this.clearCountdownTimer()
      this.requireSafety(this.state.version, 'install')
    }
  }

  private hasBlockers(): boolean {
    return this.blockers.connectedTerminals > 0 || this.blockers.unsavedDrafts > 0
  }

  /** 进入安全确认或普通待处理前，先撤销上一次尚未完成的授权意图。 */
  private clearAuthorization(): void {
    this.authorization = 'none'
  }

  private requireSafety(version: string, next: 'download' | 'install'): void {
    this.clearAuthorization()
    this.setState({ phase: 'safety', version, next })
  }

  /** 安全确认框选「稍后」：不删除已下载的包，只回到等待用户再次进入流程的状态。 */
  later(): void {
    if (this.disposed || this.state.phase !== 'safety') return
    const { version, next } = this.state
    this.clearAuthorization()
    this.setState(next === 'download' ? { phase: 'available', version } : { phase: 'ready', version })
  }

  /** 取消倒计时只保留已下载的包，不触发安装；之后可手动「重启并安装」。 */
  cancelCountdown(): void {
    if (this.disposed || this.state.phase !== 'countdown') return
    this.clearCountdownTimer()
    this.clearAuthorization()
    this.setState({ phase: 'ready', version: this.state.version })
  }

  installReady(): void {
    if (this.disposed || this.state.phase !== 'ready') return
    if (this.hasBlockers()) {
      this.requireSafety(this.state.version, 'install')
      return
    }
    this.authorization = 'normal'
    if (!this.hasDownloadedInProcess(this.state.version)) {
      // 跨启动 ready 首次安装：这次点击同时授权校验缓存与缓存缺失/损坏时的重新下载。
      this.startDownload(this.state.version)
      return
    }
    this.startCountdown(this.state.version)
  }

  private hasDownloadedInProcess(version: string): boolean {
    return this.downloadedVersion === version
  }

  /** 失败后只由用户或后续检查再次触发；重试下载沿用同一版本授权，重试安装重新走倒计时。 */
  async retry(): Promise<void> {
    if (this.disposed || this.state.phase !== 'error') return
    if (this.state.stage === 'check') {
      await this.runCheck('manual')
      return
    }
    const version = this.state.version
    if (!version) return
    if (this.state.stage === 'download') {
      this.startDownload(version)
      return
    }
    if (this.hasBlockers()) {
      this.requireSafety(version, 'install')
      return
    }
    this.authorization = 'normal'
    this.startCountdown(version)
  }

  setAutoUpdateEnabled(enabled: boolean): void {
    if (this.autoUpdateEnabled === enabled) return
    this.autoUpdateEnabled = enabled
    if (enabled) {
      if (!this.started || this.disposed) return
      this.schedule()
      return
    }
    this.clearScheduleTimers()
    // 关闭自动更新会立即撤销尚未开始的自动安装；重新打开只恢复检查调度，不恢复这次授权。
    if (this.state.phase === 'downloading' || this.state.phase === 'ready') {
      this.clearAuthorization()
    } else if (this.state.phase === 'countdown') {
      this.clearAuthorization()
      this.clearCountdownTimer()
      this.setState({ phase: 'ready', version: this.state.version })
    } else if (this.state.phase === 'safety') {
      const { version, next } = this.state
      this.clearAuthorization()
      this.setState(next === 'download' ? { phase: 'available', version } : { phase: 'ready', version })
    }
  }

  start(): void {
    if (this.started || this.disposed) return
    this.started = true
    if (this.autoUpdateEnabled) this.schedule()
  }

  private schedule(): void {
    this.clearScheduleTimers()
    this.firstTimer = setTimeout(() => {
      this.firstTimer = undefined
      void this.scheduledCheck()
      if (!this.disposed && this.autoUpdateEnabled) {
        this.intervalTimer = setInterval(() => {
          void this.scheduledCheck()
        }, this.intervalMs)
      }
    }, this.firstCheckDelayMs)
  }

  private clearScheduleTimers(): void {
    if (this.firstTimer !== undefined) clearTimeout(this.firstTimer)
    if (this.intervalTimer !== undefined) clearInterval(this.intervalTimer)
    this.firstTimer = undefined
    this.intervalTimer = undefined
  }

  private clearCountdownTimer(): void {
    if (this.countdownTimer !== undefined) clearInterval(this.countdownTimer)
    this.countdownTimer = undefined
  }

  private async scheduledCheck(): Promise<void> {
    if (this.disposed || !this.autoUpdateEnabled) return
    if (this.isBusy()) return
    await this.runCheck('auto')
  }

  private isBusy(): boolean {
    return (
      this.checkInFlight !== null ||
      this.state.phase === 'checking' ||
      this.state.phase === 'downloading' ||
      this.state.phase === 'safety' ||
      this.state.phase === 'countdown' ||
      this.state.phase === 'installing'
    )
  }

  private isPending(): boolean {
    return this.state.phase === 'available' || this.state.phase === 'ready'
  }

  private setState(next: UpdateState): void {
    if (this.disposed) return
    this.state = next
    this.options.onState(next)
  }

  private async runCheck(mode: UpdateCheckMode): Promise<void> {
    if (this.checkInFlight) return
    const silent = mode === 'auto' && this.isPending()
    const startedState = this.state
    const check: InFlightCheck = { mode, silent, startedState }
    this.checkInFlight = check
    this.clearAuthorization()
    // 待处理期间的后台检查不覆盖可见的 available/ready，避免闪 checking 或重复提醒。
    if (!silent) this.setState({ phase: 'checking' })
    try {
      const outcome = await this.options.backend.checkForUpdates()
      if (this.disposed) return
      // 关闭自动更新后不再接受任何自动检查结果；可见的 checking 回到检查前状态。
      if (mode === 'auto' && !this.autoUpdateEnabled) {
        if (!silent) this.setState(startedState)
        return
      }
      // 静默检查在途时用户已推进流程：丢弃过期结果，不覆盖新状态。
      if (silent && this.state !== startedState) return
      const next = this.resolveCheckOutcome(outcome)
      if (silent) {
        const current = this.state
        if (
          (current.phase === 'available' && next.phase === 'available' && next.version === current.version) ||
          (current.phase === 'ready' && next.phase === 'ready' && next.version === current.version)
        ) {
          // 同样的结果不重复推送，但成功检查必须清掉上一次失败留下的错误。
          if (current.checkError !== undefined) {
            this.setState(
              current.phase === 'available'
                ? { phase: 'available', version: current.version }
                : { phase: 'ready', version: current.version },
            )
          }
          return
        }
      }
      this.setState(next)
    } catch (error) {
      if (this.disposed) return
      if (mode === 'auto' && !this.autoUpdateEnabled) {
        if (!silent) this.setState(startedState)
        return
      }
      if (silent) {
        // 用户已推进流程后旧检查的失败也不能回写；仍在待处理时只附加错误码，保留阶段/版本与待安装记录。
        if (this.state !== startedState) return
        const current = this.state
        if (current.phase === 'available' || current.phase === 'ready') {
          this.setState({ ...current, checkError: classifyUpdateError(error) })
        }
        return
      }
      this.setState({ phase: 'error', stage: 'check', code: classifyUpdateError(error) })
    } finally {
      if (this.checkInFlight === check) this.checkInFlight = null
    }
  }

  private resolveCheckOutcome(outcome: UpdateCheckOutcome): UpdateState {
    const pending = this.readPending()
    if (
      outcome.kind === 'available' &&
      isStableVersion(outcome.version) &&
      isNewerThanCurrent(outcome.version, this.currentVersion)
    ) {
      if (pending && this.isUsablePending(pending, outcome.version)) {
        return { phase: 'ready', version: pending.version }
      }
      if (pending) this.clearPending()
      return { phase: 'available', version: outcome.version }
    }
    if (pending) this.clearPending()
    return { phase: 'up-to-date' }
  }

  private isUsablePending(record: PendingUpdate, offeredVersion: string): boolean {
    return (
      isStableVersion(record.version) &&
      normalizedVersion(record.version) === normalizedVersion(offeredVersion) &&
      isNewerThanCurrent(record.version, this.currentVersion) &&
      isUsableInstallerFile(record.downloadedFile)
    )
  }

  private readPending(): PendingUpdate | null {
    try {
      return this.options.pendingStore?.read() ?? null
    } catch {
      return null
    }
  }

  private clearPending(): void {
    try {
      this.options.pendingStore?.clear()
    } catch {
      // 清理失败不影响检查结果与后续流程。
    }
  }

  private startDownload(version: string): void {
    const token = ++this.downloadToken
    this.setState({ phase: 'downloading', version, percent: 0 })
    let pending: Promise<void>
    try {
      pending = Promise.resolve(this.options.backend.downloadUpdate())
    } catch (error) {
      this.failDownload(error, version, token)
      return
    }
    pending.then(
      () => this.finishDownload(version, token),
      (error) => this.failDownload(error, version, token),
    )
  }

  private handleProgress(percent: number): void {
    if (this.disposed || this.state.phase !== 'downloading' || !Number.isFinite(percent)) return
    const next = Math.min(100, Math.max(0, Math.round(percent)))
    if (next === this.state.percent) return
    this.setState({ ...this.state, percent: next })
  }

  private handleDownloaded(version: string, downloadedFile: string): void {
    if (this.disposed) return
    if (this.state.phase === 'downloading' && this.state.version === version) {
      this.finishDownload(version, this.downloadToken, downloadedFile)
      return
    }
    // downloadPromise 先 resolve 时状态已推进：迟到的完成事件只补写记录，不再重复转移状态。
    const state = this.state
    if (
      (state.phase === 'countdown' ||
        state.phase === 'ready' ||
        state.phase === 'safety' ||
        state.phase === 'installing') &&
      state.version === version &&
      this.hasDownloadedInProcess(version)
    ) {
      this.persistPending(version, downloadedFile)
    }
  }

  private finishDownload(version: string, token: number, downloadedFile?: string): void {
    if (
      this.disposed ||
      token !== this.downloadToken ||
      this.state.phase !== 'downloading' ||
      this.state.version !== version
    ) {
      return
    }
    // 写盘必须发生在任何安装/倒计时之前，且同步完成：直接安装路径不能因异步写丢失待安装记录。
    this.persistPending(version, downloadedFile)
    this.downloadedVersion = version
    // 授权已被撤销（例如下载期间关闭自动更新）：保留下载结果，但只能由用户再次手动安装。
    if (this.authorization === 'none') {
      this.setState({ phase: 'ready', version })
      return
    }
    if (this.authorization === 'safety-confirmed') {
      void this.installNow(version)
      return
    }
    if (this.hasBlockers()) {
      this.requireSafety(version, 'install')
      return
    }
    this.startCountdown(version)
  }

  private failDownload(error: unknown, version: string, token: number): void {
    if (
      this.disposed ||
      token !== this.downloadToken ||
      this.state.phase !== 'downloading' ||
      this.state.version !== version
    ) {
      return
    }
    // 下载失败（含跨启动校验缓存失败）后不能把旧安装包当待安装；成功后重试会重新写入记录。
    this.clearPending()
    this.setState({ phase: 'error', stage: 'download', code: classifyUpdateError(error), version })
  }

  private handleBackendError(error: unknown): void {
    if (this.disposed) return
    if (this.state.phase === 'downloading') this.failDownload(error, this.state.version, this.downloadToken)
    else if (this.state.phase === 'installing') this.failInstall(error, this.state.version)
  }

  /** 下载完成后尽快持久化；已有一模一样的记录时跳过写入，事件与 Promise 重复报完成也只写一次。 */
  private persistPending(version: string, downloadedFile: string | undefined): void {
    const store = this.options.pendingStore
    if (!store || !downloadedFile) return
    try {
      const existing = store.read()
      if (existing && existing.version === version && existing.downloadedFile === downloadedFile) return
      store.write({ version, downloadedFile })
    } catch {
      // 待安装记录写失败不影响下载完成后的状态机。
    }
  }

  private startCountdown(version: string): void {
    this.clearCountdownTimer()
    this.setState({ phase: 'countdown', version, seconds: this.countdownSeconds })
    this.countdownTimer = setInterval(() => this.tickCountdown(), 1000)
  }

  private tickCountdown(): void {
    if (this.disposed || this.state.phase !== 'countdown') {
      this.clearCountdownTimer()
      return
    }
    const remaining = this.state.seconds - 1
    if (remaining <= 0) {
      this.clearCountdownTimer()
      void this.installNow(this.state.version)
      return
    }
    this.setState({ phase: 'countdown', version: this.state.version, seconds: remaining })
  }

  private async installNow(version: string): Promise<void> {
    if (this.disposed || this.state.phase === 'installing') return
    const token = ++this.installToken
    this.setState({ phase: 'installing', version })
    if (this.options.beforeInstall) {
      try {
        await this.options.beforeInstall()
      } catch {
        // 与 before-quit 的落盘流程一致：等待当期写入落定，失败也不让应用永远停在 installing。
      }
    }
    const current = this.getState()
    if (this.disposed || token !== this.installToken || current.phase !== 'installing' || current.version !== version) return
    try {
      this.options.backend.quitAndInstall(true, true)
    } catch (error) {
      this.failInstall(error, version)
    }
  }

  private failInstall(error: unknown, version: string): void {
    if (this.disposed || this.state.phase !== 'installing' || this.state.version !== version) return
    this.setState({ phase: 'error', stage: 'install', code: classifyUpdateError(error), version })
  }

  dispose(): void {
    this.disposed = true
    this.clearScheduleTimers()
    this.clearCountdownTimer()
    for (const off of this.unsubscribe.splice(0)) off()
  }
}
