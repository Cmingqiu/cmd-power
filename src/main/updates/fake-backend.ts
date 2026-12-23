import { appendFileSync } from 'node:fs'
import type { UpdateBackend, UpdateCheckOutcome } from './backend'
import { DEFAULT_CHECK_INTERVAL_MS } from './service'

const FAKE_FIRST_CHECK_DELAY_MS = 100
export const FAKE_UPDATE_VERSION = '9.9.9'

function nonNegativeInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback
  const value = Number(raw)
  return Number.isInteger(value) && value >= 0 ? value : fallback
}

/** 假模式的计时缩短到可测范围；可由仅测试环境变量覆盖，业务默认值仍在 service 中。 */
export function fakeUpdateTiming(env: NodeJS.ProcessEnv): { firstCheckDelayMs: number; intervalMs: number } {
  return {
    firstCheckDelayMs: nonNegativeInt(env['CMDPOWER_TEST_UPDATE_FIRST_DELAY_MS'], FAKE_FIRST_CHECK_DELAY_MS),
    intervalMs: nonNegativeInt(env['CMDPOWER_TEST_UPDATE_INTERVAL_MS'], DEFAULT_CHECK_INTERVAL_MS),
  }
}

/**
 * 仅测试环境启用的假更新后端：不发真实网络请求，按环境变量给出检查结果；
 * 可把每次检查写入 CMDPOWER_TEST_UPDATE_LOG，便于 E2E 证明关闭后不再自动请求。
 */
export function createFakeUpdateBackend(env: NodeJS.ProcessEnv = process.env): UpdateBackend {
  const version = env['CMDPOWER_TEST_UPDATE_VERSION']?.trim() || FAKE_UPDATE_VERSION
  const failChecks = nonNegativeInt(env['CMDPOWER_TEST_UPDATE_FAIL_CHECKS'], 0)
  const delayMs = nonNegativeInt(env['CMDPOWER_TEST_UPDATE_CHECK_DELAY_MS'], 0)
  const logPath = env['CMDPOWER_TEST_UPDATE_LOG']
  let checks = 0

  return {
    async checkForUpdates(): Promise<UpdateCheckOutcome> {
      checks += 1
      const fails = checks <= failChecks
      const outcome = fails ? 'error' : version === 'none' ? 'up-to-date' : 'available'
      if (logPath) {
        try {
          const entry = {
            op: 'check',
            index: checks,
            outcome,
            ...(outcome === 'available' ? { version } : {}),
          }
          appendFileSync(logPath, `${JSON.stringify(entry)}\n`, 'utf8')
        } catch {
          // 测试日志写失败不影响更新检查流程本身。
        }
      }
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs))
      if (fails) throw new Error('模拟更新检查失败：无法连接更新服务器')
      if (version === 'none') return { kind: 'not-available' }
      return { kind: 'available', version }
    },
  }
}
