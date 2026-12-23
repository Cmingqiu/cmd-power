import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'

type UpdateLogEntry = {
  op: string
  index?: number
  outcome?: string
  version?: string
  percent?: number
  silent?: boolean
  runAfter?: boolean
  downloadedFile?: string
}

async function launch(userData: string, env: Record<string, string>): Promise<ElectronApplication> {
  return await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      USERPROFILE: userData,
      HOME: userData,
      CMDPOWER_TEST_UPDATE: '1',
      ...env,
    },
  })
}

async function readLog(logPath: string): Promise<UpdateLogEntry[]> {
  try {
    const raw = await readFile(logPath, 'utf8')
    return raw
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as UpdateLogEntry)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

async function ops(logPath: string, op: string): Promise<UpdateLogEntry[]> {
  return (await readLog(logPath)).filter((entry) => entry.op === op)
}

async function tempWorkspace(): Promise<{ userData: string; log: string }> {
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-updates-pending-'))
  return { userData, log: join(userData, 'updates.log') }
}

function updateEnv(log: string, overrides: Record<string, string> = {}): Record<string, string> {
  return {
    CMDPOWER_TEST_UPDATE_VERSION: '9.9.9',
    CMDPOWER_TEST_UPDATE_FIRST_DELAY_MS: '100',
    CMDPOWER_TEST_UPDATE_INTERVAL_MS: '600000',
    CMDPOWER_TEST_UPDATE_CHECK_DELAY_MS: '0',
    CMDPOWER_TEST_UPDATE_DOWNLOAD_MS: '400',
    CMDPOWER_TEST_UPDATE_DOWNLOAD_STEPS: '2',
    CMDPOWER_TEST_UPDATE_COUNTDOWN_SECONDS: '3',
    CMDPOWER_TEST_UPDATE_LOG: log,
    ...overrides,
  }
}

async function openAbout(page: Page): Promise<{ dialog: Locator; panel: Locator }> {
  await page.getByRole('button', { name: '设置' }).click()
  const dialog = page.getByRole('dialog', { name: '设置' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('tab', { name: '关于CmdPower' }).click()
  const panel = dialog.getByRole('tabpanel', { name: '关于CmdPower' })
  await expect(panel).toBeVisible()
  return { dialog, panel }
}

/** 关闭启动时自动打开的本地终端，避免进入 05 的安全确认。普通退出后会话清单为空，重启后可能没有该标签。 */
async function ensureNoConnectedTerminal(page: Page): Promise<void> {
  const tab = page.getByRole('tab', { name: '本地终端', exact: true })
  const appeared = await tab
    .waitFor({ state: 'visible', timeout: 3000 })
    .then(() => true)
    .catch(() => false)
  if (!appeared) return
  await page.getByRole('button', { name: '关闭 本地终端', exact: true }).click()
  await expect(tab).toHaveCount(0)
  await page.waitForTimeout(200)
}

async function pendingFile(userData: string): Promise<{ version: string; downloadedFile: string }> {
  return JSON.parse(await readFile(join(userData, 'pending-update.json'), 'utf8')) as {
    version: string
    downloadedFile: string
  }
}

async function seedPending(userData: string, version = '9.9.9'): Promise<void> {
  const cacheDir = join(userData, 'fake-update-cache')
  await mkdir(cacheDir, { recursive: true })
  const downloadedFile = join(cacheDir, `cmdpower-fake-update-${version}.exe`)
  await writeFile(downloadedFile, `cmdpower fake installer ${version}\n`, 'utf8')
  await writeFile(join(userData, 'pending-update.json'), JSON.stringify({ version, downloadedFile }), 'utf8')
}

test('确认→下载→取消倒计时→普通退出不安装→同 userData 重启直接显示已下载待安装→点一次重启并安装（缓存命中不重下）', async () => {
  test.setTimeout(240_000)
  const { userData, log } = await tempWorkspace()
  const env = updateEnv(log)
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData, env)
    let page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await ensureNoConnectedTerminal(page)
    const firstToast = page.getByTestId('update-toast')
    await expect(firstToast).toBeVisible({ timeout: 15_000 })
    await expect(firstToast).toHaveAttribute('data-phase', 'available')
    expect(await ops(log, 'download-start')).toEqual([])
    expect(await ops(log, 'install')).toEqual([])

    await firstToast.getByRole('button', { name: '确认更新' }).click()
    await expect(firstToast).toHaveAttribute('data-phase', 'countdown', { timeout: 10_000 })
    expect(await ops(log, 'download-start')).toHaveLength(1)
    expect(await ops(log, 'download-done')).toHaveLength(1)
    expect(await ops(log, 'install')).toEqual([])

    const pendingBeforeExit = await pendingFile(userData)
    expect(pendingBeforeExit.version).toBe('9.9.9')
    expect(pendingBeforeExit.downloadedFile.startsWith(join(userData, 'fake-update-cache'))).toBe(true)
    expect(existsSync(pendingBeforeExit.downloadedFile)).toBe(true)
    expect((await stat(pendingBeforeExit.downloadedFile)).size).toBeGreaterThan(0)

    await firstToast.getByRole('button', { name: '取消' }).click()
    await expect(firstToast).toHaveAttribute('data-phase', 'ready')
    await expect(firstToast).toContainText('新版本 9.9.9 已下载，等待安装')
    // 取消后等过原倒计时时限也不自动安装。
    await page.waitForTimeout(3500)
    expect(await ops(log, 'install')).toEqual([])
    expect(await pendingFile(userData)).toEqual(pendingBeforeExit)

    await app.close()
    app = undefined
    expect(await ops(log, 'install')).toEqual([])
    expect(await pendingFile(userData)).toEqual(pendingBeforeExit)

    app = await launch(userData, env)
    page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await ensureNoConnectedTerminal(page)
    const toast = page.getByTestId('update-toast')
    await expect(toast).toBeVisible({ timeout: 15_000 })
    await expect(toast).toHaveAttribute('data-phase', 'ready')
    await expect(toast).toContainText('新版本 9.9.9 已下载，等待安装')
    await expect(toast.getByRole('button', { name: '重启并安装' })).toBeVisible()
    await expect(toast.getByRole('button', { name: '稍后' })).toBeVisible()
    // 重启后只做检查，没有新的下载步骤，也没有安装调用。
    expect(await ops(log, 'check')).toHaveLength(2)
    expect(await ops(log, 'download-start')).toHaveLength(1)
    expect(await ops(log, 'download-done')).toHaveLength(1)
    expect(await ops(log, 'cache-hit')).toEqual([])
    expect(await ops(log, 'install')).toEqual([])

    const { panel } = await openAbout(page)
    const status = panel.getByTestId('about-update-status')
    await expect(status).toHaveText('新版本 9.9.9 已下载，等待安装')
    const installButton = panel.getByRole('button', { name: '重启并安装' })
    await expect(installButton).toBeVisible()
    const checkButton = panel.getByRole('button', { name: '检查更新' })
    await expect(checkButton).toBeEnabled()
    // ready 时手动检查必须真的向后端查询；同版本且缓存仍在时仍保持 ready，不重下也不安装。
    await checkButton.click()
    await expect.poll(async () => (await ops(log, 'check')).length).toBe(3)
    await expect(status).toHaveText('新版本 9.9.9 已下载，等待安装')
    await expect(installButton).toBeVisible()
    expect(await pendingFile(userData)).toEqual(pendingBeforeExit)
    expect(await ops(log, 'download-start')).toHaveLength(1)
    expect(await ops(log, 'install')).toEqual([])

    await installButton.click()
    await expect(toast).toHaveAttribute('data-phase', 'countdown')
    await expect(status).toContainText(/将在 [1-3] 秒后重启安装 9\.9\.9/)
    // 缓存命中走同一个 downloadUpdate 接口但不重新网络下载。
    expect(await ops(log, 'cache-hit')).toHaveLength(1)
    expect(await ops(log, 'download-start')).toHaveLength(1)
    expect(await ops(log, 'install')).toEqual([])
    await expect(toast).toHaveAttribute('data-phase', 'installing', { timeout: 6000 })
    await expect(status).toHaveText('正在安装 9.9.9')
    const installs = await ops(log, 'install')
    expect(installs).toHaveLength(1)
    expect(installs[0]).toMatchObject({ op: 'install', version: '9.9.9', silent: true, runAfter: true })
    expect(await ops(log, 'download-start')).toHaveLength(1)
    expect(await ops(log, 'download-done')).toHaveLength(1)
    expect(await ops(log, 'cache-hit')).toHaveLength(1)
    // 安装调用不提前删除记录；真实安装成功后由新版本启动时的检查清理。
    expect(await pendingFile(userData)).toEqual(pendingBeforeExit)

    await app.close()
    app = undefined
    expect(await ops(log, 'install')).toHaveLength(1)
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('ready 时手动检查失败显示 error(check) 并保留记录，再次成功恢复 ready；发现更高版本清旧记录进入 available', async () => {
  test.setTimeout(240_000)
  const { userData, log } = await tempWorkspace()
  await seedPending(userData)
  let app: ElectronApplication | undefined
  try {
    app = await launch(
      userData,
      updateEnv(log, {
        CMDPOWER_TEST_UPDATE_VERSION: '9.9.9',
        CMDPOWER_TEST_UPDATE_FIRST_DELAY_MS: '600000',
        CMDPOWER_TEST_UPDATE_FAIL_CHECKS: '1',
        CMDPOWER_TEST_UPDATE_CHECK_DELAY_MS: '150',
      }),
    )
    let page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    const { panel } = await openAbout(page)
    const status = panel.getByTestId('about-update-status')
    await expect(status).toHaveText('空闲')
    const checkButton = panel.getByRole('button', { name: '检查更新' })

    await checkButton.click()
    await expect(status).toContainText('检查更新失败')
    await expect(status).toContainText('无法连接更新服务器')
    await expect(checkButton).toBeEnabled()
    expect(existsSync(join(userData, 'pending-update.json'))).toBe(true)
    expect(await ops(log, 'install')).toEqual([])

    await checkButton.click()
    await expect(status).toHaveText('新版本 9.9.9 已下载，等待安装')
    expect(existsSync(join(userData, 'pending-update.json'))).toBe(true)
    expect(await ops(log, 'download-start')).toEqual([])
    expect(await ops(log, 'install')).toEqual([])

    await checkButton.click()
    await expect(status).toHaveText('新版本 9.9.9 已下载，等待安装')
    await expect.poll(async () => (await ops(log, 'check')).length).toBe(3)
    expect(existsSync(join(userData, 'pending-update.json'))).toBe(true)
    expect(await ops(log, 'download-start')).toEqual([])
    expect(await ops(log, 'install')).toEqual([])
    await app.close()
    app = undefined

    app = await launch(userData, updateEnv(log, { CMDPOWER_TEST_UPDATE_VERSION: '10.0.0' }))
    page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    const toast = page.getByTestId('update-toast')
    await expect(toast).toHaveAttribute('data-phase', 'available', { timeout: 15_000 })
    await expect(toast).toContainText('10.0.0')
    expect(existsSync(join(userData, 'pending-update.json'))).toBe(false)
    expect(await ops(log, 'download-start')).toEqual([])
    expect(await ops(log, 'install')).toEqual([])
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('ready 后更新源不再提供该版本：自动检查清理待安装记录并进入 up-to-date，不弹提示不安装', async () => {
  test.setTimeout(240_000)
  const { userData, log } = await tempWorkspace()
  await seedPending(userData)
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData, updateEnv(log, { CMDPOWER_TEST_UPDATE_VERSION: 'none' }))
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('update-toast')).toHaveCount(0)
    const { panel } = await openAbout(page)
    await expect(panel.getByTestId('about-update-status')).toHaveText('已是最新', { timeout: 15_000 })
    expect(existsSync(join(userData, 'pending-update.json'))).toBe(false)
    expect(await ops(log, 'install')).toEqual([])
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('自动更新关闭时重启不自动检查；手动检查仍发现已下载待安装，点击一次安装走缓存命中', async () => {
  test.setTimeout(240_000)
  const { userData, log } = await tempWorkspace()
  const env = updateEnv(log, { CMDPOWER_TEST_UPDATE_FIRST_DELAY_MS: '600000' })
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData, env)
    let page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await ensureNoConnectedTerminal(page)
    let { panel } = await openAbout(page)
    const toggle = panel.getByLabel('自动更新')
    const status = panel.getByTestId('about-update-status')
    await expect(toggle).toBeChecked()
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    await expect
      .poll(async () => {
        const settings = JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8')) as { autoUpdate?: unknown }
        return settings.autoUpdate
      })
      .toBe(false)
    expect(await ops(log, 'check')).toEqual([])

    await panel.getByRole('button', { name: '检查更新' }).click()
    await expect(status).toHaveText('发现新版本 9.9.9')
    await panel.getByRole('button', { name: '下载并更新' }).click()
    await expect(status).toContainText('正在下载 9.9.9')
    const toast = page.getByTestId('update-toast')
    await expect(toast).toHaveAttribute('data-phase', 'countdown', { timeout: 10_000 })
    expect(await ops(log, 'download-start')).toHaveLength(1)
    await toast.getByRole('button', { name: '取消' }).click()
    await expect(status).toHaveText('新版本 9.9.9 已下载，等待安装')
    expect(await ops(log, 'install')).toEqual([])
    const pending = await pendingFile(userData)

    await app.close()
    app = undefined
    expect(await ops(log, 'install')).toEqual([])

    // 重启后自动更新仍关闭：不自动检查、不提示；手动检查才能发现缓存待安装。
    app = await launch(userData, env)
    page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await ensureNoConnectedTerminal(page)
    await page.waitForTimeout(1200)
    expect(await ops(log, 'check')).toHaveLength(1)
    await expect(page.getByTestId('update-toast')).toHaveCount(0)

    ;({ panel } = await openAbout(page))
    const restartedToggle = panel.getByLabel('自动更新')
    const restartedStatus = panel.getByTestId('about-update-status')
    await expect(restartedToggle).not.toBeChecked()
    await expect(restartedStatus).toHaveText('空闲')

    await panel.getByRole('button', { name: '检查更新' }).click()
    await expect(restartedStatus).toHaveText('新版本 9.9.9 已下载，等待安装')
    expect(await ops(log, 'check')).toHaveLength(2)
    expect(await ops(log, 'download-start')).toHaveLength(1)
    expect(await ops(log, 'cache-hit')).toEqual([])
    expect(await ops(log, 'install')).toEqual([])

    await panel.getByRole('button', { name: '重启并安装' }).click()
    const restartedToast = page.getByTestId('update-toast')
    await expect(restartedToast).toHaveAttribute('data-phase', 'countdown')
    await expect(restartedToast).toContainText(/将在 [1-3] 秒后重启安装 9\.9\.9/)
    expect(await ops(log, 'cache-hit')).toHaveLength(1)
    expect(await ops(log, 'download-start')).toHaveLength(1)
    expect(await ops(log, 'install')).toEqual([])
    await expect(restartedToast).toHaveAttribute('data-phase', 'installing', { timeout: 6000 })
    await expect(restartedStatus).toHaveText('正在安装 9.9.9')
    const installs = await ops(log, 'install')
    expect(installs).toHaveLength(1)
    expect(installs[0]).toMatchObject({ op: 'install', version: '9.9.9', silent: true, runAfter: true })
    expect(await ops(log, 'download-start')).toHaveLength(1)
    expect(await pendingFile(userData)).toEqual(pending)
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})
