import type { UpdateBlockers, UpdateState } from '../../shared/ipc'
import type { UpdateBackend } from './backend'
import { readableUpdateError } from './error'

export const DEFAULT_FIRST_CHECK_DELAY_MS = 5000
export const DEFAULT_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000
export const DEFAULT_COUNTDOWN_SECONDS = 10

function sanitizeCount(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
}

/** 只接受正式稳定版：带预发布后缀（-beta/-rc）的版本不进入可用更新。 */
export function isStableVersion(version: string): boolean {
  const withoutBuild = version.split('+', 1)[0]?.replace(/^v/, '') ?? ''
  return /^\d+\.\d+\.\d+$/.test(withoutBuild)
}

export type UpdateServiceOptions = {
  backend: UpdateBackend
  autoUpdateEnabled: boolean
  onState: (state: UpdateState) => void
  firstCheckDelayMs?: number
  intervalMs?: number
  countdownSeconds?: number
  /** 安装启动前的既有退出前落盘流程；失败时与普通退出一致，仍继续安装。 */
  beforeInstall?: () => Promise<void> | void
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
  private readonly unsubscribe: (() => void)[] = []
  private downloadToken = 0
  private installToken = 0
  /** 确认更新/手动安装授予本次下载、安装与重启；关闭自动更新会撤销尚未开始的自动安装。 */
  private installAuthorized = false
  /** 安全确认框里的第二次确认：下载完成后直接安装，不再倒计时或确认。 */
  private safetyConfirmed = false
  /** 渲染层上报的最新工作现场计数；主进程只在关键节点读取，不据此清空当前状态。 */
  private blockers: UpdateBlockers = { connectedTerminals: 0, unsavedDrafts: 0 }

  constructor(private readonly options: UpdateServiceOptions) {
    this.autoUpdateEnabled = options.autoUpdateEnabled
    this.firstCheckDelayMs = options.firstCheckDelayMs ?? DEFAULT_FIRST_CHECK_DELAY_MS
    this.intervalMs = options.intervalMs ?? DEFAULT_CHECK_INTERVAL_MS
    const countdownSeconds = options.countdownSeconds ?? DEFAULT_COUNTDOWN_SECONDS
    this.countdownSeconds =
      Number.isFinite(countdownSeconds) && countdownSeconds > 0 ? Math.floor(countdownSeconds) : DEFAULT_COUNTDOWN_SECONDS
    this.unsubscribe.push(
      options.backend.onProgress((percent) => this.handleProgress(percent)),
      options.backend.onDownloaded((version) => this.handleDownloaded(version)),
      options.backend.onError((error) => this.handleBackendError(error)),
    )
  }

  getState(): UpdateState {
    return this.state
  }

  /** 手动检查：不受自动更新开关限制，但忙碌中（含检查在途）忽略。 */
  async check(): Promise<void> {
    if (this.disposed || this.isBusy()) return
    await this.runCheck()
  }

  /** 一次确认即授权下载、安装与重启；只在 available 有效，重复动作安全忽略。 */
  confirm(): void {
    if (this.disposed || this.state.phase !== 'available') return
    if (this.hasBlockers()) {
      this.installAuthorized = false
      this.safetyConfirmed = false
      this.setState({ phase: 'safety', version: this.state.version, next: 'download' })
      return
    }
    this.installAuthorized = true
    this.safetyConfirmed = false
    this.startDownload(this.state.version)
  }

  /** 安全确认框里的明确确认：授权下载或直接安装；之后计数变化不再重复确认。 */
  confirmSafety(): void {
    if (this.disposed || this.state.phase !== 'safety') return
    const { version, next } = this.state
    this.installAuthorized = true
    this.safetyConfirmed = true
    if (next === 'download') {
      this.startDownload(version)
      return
    }
    this.clearCountdownTimer()
    void this.installNow(version)
  }

  setBlockers(blockers: UpdateBlockers): void {
    this.blockers = {
      connectedTerminals: sanitizeCount(blockers.connectedTerminals),
      unsavedDrafts: sanitizeCount(blockers.unsavedDrafts),
    }
    if (this.state.phase === 'countdown' && this.hasBlockers()) {
      this.clearCountdownTimer()
      this.installAuthorized = false
      this.safetyConfirmed = false
      this.setState({ phase: 'safety', version: this.state.version, next: 'install' })
    }
  }

  private hasBlockers(): boolean {
    return this.blockers.connectedTerminals > 0 || this.blockers.unsavedDrafts > 0
  }

  /** 安全确认框选「稍后」：不删除已下载的包，只回到等待用户再次进入流程的状态。 */
  later(): void {
    if (this.disposed || this.state.phase !== 'safety') return
    const { version, next } = this.state
    this.installAuthorized = false
    this.safetyConfirmed = false
    this.setState(next === 'download' ? { phase: 'available', version } : { phase: 'ready', version })
  }

  /** 取消倒计时只保留已下载的包，不触发安装；之后可手动「重启并安装」。 */
  cancelCountdown(): void {
    if (this.disposed || this.state.phase !== 'countdown') return
    this.clearCountdownTimer()
    this.installAuthorized = false
    this.safetyConfirmed = false
    this.setState({ phase: 'ready', version: this.state.version })
  }

  installReady(): void {
    if (this.disposed || this.state.phase !== 'ready') return
    if (this.hasBlockers()) {
      this.installAuthorized = false
      this.safetyConfirmed = false
      this.setState({ phase: 'safety', version: this.state.version, next: 'install' })
      return
    }
    this.installAuthorized = true
    this.safetyConfirmed = false
    this.startCountdown(this.state.version)
  }

  /** 失败后只由用户或后续检查再次触发；重试下载沿用同一版本授权，重试安装重新走倒计时。 */
  async retry(): Promise<void> {
    if (this.disposed || this.state.phase !== 'error') return
    if (this.state.stage === 'check') {
      await this.runCheck()
      return
    }
    const version = this.state.version
    if (!version) return
    if (this.state.stage === 'download') {
      this.startDownload(version)
      return
    }
    this.safetyConfirmed = false
    if (this.hasBlockers()) {
      this.installAuthorized = false
      this.setState({ phase: 'safety', version, next: 'install' })
      return
    }
    this.installAuthorized = true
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
      this.installAuthorized = false
      this.safetyConfirmed = false
    } else if (this.state.phase === 'countdown') {
      this.installAuthorized = false
      this.safetyConfirmed = false
      this.clearCountdownTimer()
      this.setState({ phase: 'ready', version: this.state.version })
    } else if (this.state.phase === 'safety') {
      const { version, next } = this.state
      this.installAuthorized = false
      this.safetyConfirmed = false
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
    if (this.isBusy() || this.isPending()) return
    await this.runCheck()
  }

  private isBusy(): boolean {
    return (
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

  private async runCheck(): Promise<void> {
    this.installAuthorized = false
    this.safetyConfirmed = false
    this.setState({ phase: 'checking' })
    try {
      const outcome = await this.options.backend.checkForUpdates()
      if (this.disposed) return
      if (outcome.kind === 'available' && isStableVersion(outcome.version)) {
        this.setState({ phase: 'available', version: outcome.version })
      } else {
        this.setState({ phase: 'up-to-date' })
      }
    } catch (error) {
      if (this.disposed) return
      this.setState({ phase: 'error', stage: 'check', message: readableUpdateError(error) })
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

  private handleDownloaded(version: string): void {
    if (this.disposed || this.state.phase !== 'downloading' || this.state.version !== version) return
    this.finishDownload(version, this.downloadToken)
  }

  private finishDownload(version: string, token: number): void {
    if (
      this.disposed ||
      token !== this.downloadToken ||
      this.state.phase !== 'downloading' ||
      this.state.version !== version
    ) {
      return
    }
    // 关闭自动更新撤销的是尚未开始的自动安装；手动开关关闭时的显式确认仍能走倒计时。
    if (!this.installAuthorized) {
      this.safetyConfirmed = false
      this.setState({ phase: 'ready', version })
      return
    }
    if (this.safetyConfirmed) {
      void this.installNow(version)
      return
    }
    if (this.hasBlockers()) {
      this.installAuthorized = false
      this.safetyConfirmed = false
      this.setState({ phase: 'safety', version, next: 'install' })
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
    this.setState({ phase: 'error', stage: 'download', message: readableUpdateError(error), version })
  }

  private handleBackendError(error: unknown): void {
    if (this.disposed) return
    if (this.state.phase === 'downloading') this.failDownload(error, this.state.version, this.downloadToken)
    else if (this.state.phase === 'installing') this.failInstall(error, this.state.version)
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
    this.setState({ phase: 'error', stage: 'install', message: readableUpdateError(error), version })
  }

  dispose(): void {
    this.disposed = true
    this.clearScheduleTimers()
    this.clearCountdownTimer()
    for (const off of this.unsubscribe.splice(0)) off()
  }
}
