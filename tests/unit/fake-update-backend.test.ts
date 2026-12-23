import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeUpdateBackend, fakeUpdateTiming } from '../../src/main/updates/fake-backend'
import { DEFAULT_CHECK_INTERVAL_MS } from '../../src/main/updates/service'

const directories: string[] = []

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
})
