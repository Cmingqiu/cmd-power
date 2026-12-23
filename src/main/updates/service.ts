import type { UpdateState } from '../../shared/ipc'
import type { UpdateBackend } from './backend'
import { readableUpdateError } from './error'

export const DEFAULT_FIRST_CHECK_DELAY_MS = 5000
export const DEFAULT_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000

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
}

/** 检查/更新流程编排。不 import Electron，时钟与后端均由外部注入。 */
export class UpdateService {
  private state: UpdateState = { phase: 'idle' }
  private autoUpdateEnabled: boolean
  private started = false
  private disposed = false
  private firstTimer: ReturnType<typeof setTimeout> | undefined
  private intervalTimer: ReturnType<typeof setInterval> | undefined
  private readonly firstCheckDelayMs: number
  private readonly intervalMs: number

  constructor(private readonly options: UpdateServiceOptions) {
    this.autoUpdateEnabled = options.autoUpdateEnabled
    this.firstCheckDelayMs = options.firstCheckDelayMs ?? DEFAULT_FIRST_CHECK_DELAY_MS
    this.intervalMs = options.intervalMs ?? DEFAULT_CHECK_INTERVAL_MS
  }

  getState(): UpdateState {
    return this.state
  }

  /** 手动检查：不受自动更新开关限制，但忙碌中（含检查在途）忽略。 */
  async check(): Promise<void> {
    if (this.disposed || this.isBusy()) return
    await this.runCheck()
  }

  setAutoUpdateEnabled(enabled: boolean): void {
    if (this.autoUpdateEnabled === enabled) return
    this.autoUpdateEnabled = enabled
    if (!this.started || this.disposed) return
    if (enabled) this.schedule()
    else this.clearTimers()
  }

  start(): void {
    if (this.started || this.disposed) return
    this.started = true
    if (this.autoUpdateEnabled) this.schedule()
  }

  private schedule(): void {
    this.clearTimers()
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

  private clearTimers(): void {
    if (this.firstTimer !== undefined) clearTimeout(this.firstTimer)
    if (this.intervalTimer !== undefined) clearInterval(this.intervalTimer)
    this.firstTimer = undefined
    this.intervalTimer = undefined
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
    this.state = next
    this.options.onState(next)
  }

  private async runCheck(): Promise<void> {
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

  dispose(): void {
    this.disposed = true
    this.clearTimers()
  }
}
