import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { contrastRatio } from '../helpers/theme-harness'
import { chooseOption } from '../helpers/select'

type UpdateLogEntry = {
  op: string
  index?: number
  outcome?: string
  version?: string
  percent?: number
  silent?: boolean
  runAfter?: boolean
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

async function readAutoUpdate(userData: string): Promise<unknown> {
  try {
    const raw = JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8')) as { autoUpdate?: unknown }
    return raw.autoUpdate
  } catch {
    return undefined
  }
}

async function tempWorkspace(): Promise<{ userData: string; log: string }> {
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-updates-install-'))
  return { userData, log: join(userData, 'updates.log') }
}

function updateEnv(log: string, overrides: Record<string, string> = {}): Record<string, string> {
  return {
    CMDPOWER_TEST_UPDATE_VERSION: '9.9.9',
    CMDPOWER_TEST_UPDATE_FIRST_DELAY_MS: '100',
    CMDPOWER_TEST_UPDATE_INTERVAL_MS: '600000',
    CMDPOWER_TEST_UPDATE_CHECK_DELAY_MS: '0',
    CMDPOWER_TEST_UPDATE_DOWNLOAD_MS: '600',
    CMDPOWER_TEST_UPDATE_DOWNLOAD_STEPS: '4',
    CMDPOWER_TEST_UPDATE_COUNTDOWN_SECONDS: '2',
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

/** 这些用例验证无工作现场时的自动下载链路；先关掉默认本地终端，避免进入 05 的安全确认。 */
async function ensureNoConnectedTerminal(page: Page): Promise<void> {
  const tab = page.getByRole('tab', { name: '本地终端', exact: true })
  await expect(tab).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: '关闭 本地终端', exact: true }).click()
  await expect(tab).toHaveCount(0)
  await expect(page.locator('[data-status="connected"]')).toHaveCount(0)
  await page.waitForTimeout(200)
}

async function toastMetrics(toast: Locator) {
  return await toast.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    const text = element.querySelector('.update-toast__text')
    const textRect = text?.getBoundingClientRect()
    const style = text ? getComputedStyle(text) : null
    const buttons = [...element.querySelectorAll('button')].map((button) => {
      const box = button.getBoundingClientRect()
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      return {
        label: button.textContent?.trim() ?? '',
        left: box.left,
        top: box.top,
        right: box.right,
        bottom: box.bottom,
        hit: Boolean(hit && button.contains(hit)),
      }
    })
    return {
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      ink: style?.color ?? '',
      surface: getComputedStyle(document.documentElement).getPropertyValue('--bg-raised').trim(),
      fontSize: style ? Number.parseFloat(style.fontSize) : 0,
      textInside: Boolean(
        textRect &&
          textRect.left >= rect.left &&
          textRect.right <= rect.right &&
          textRect.top >= rect.top &&
          textRect.bottom <= rect.bottom,
      ),
      buttons,
      dialogs: document.querySelectorAll('.dialog-backdrop').length,
    }
  })
}

function expectToastContained(
  metrics: Awaited<ReturnType<typeof toastMetrics>>,
  label: string,
): void {
  expect(metrics.left, `${label} 左边界`).toBeGreaterThanOrEqual(0)
  expect(metrics.top, `${label} 上边界`).toBeGreaterThanOrEqual(0)
  expect(metrics.right, `${label} 右边界`).toBeLessThanOrEqual(metrics.viewportWidth)
  expect(metrics.bottom, `${label} 下边界`).toBeLessThanOrEqual(metrics.viewportHeight)
  expect(metrics.scrollWidth, `${label} 横向溢出`).toBeLessThanOrEqual(metrics.clientWidth + 1)
  expect(metrics.scrollHeight, `${label} 纵向溢出`).toBeLessThanOrEqual(metrics.clientHeight + 1)
  expect(metrics.textInside, `${label} 文案越界`).toBe(true)
  for (const button of metrics.buttons) {
    expect(button.left, `${label} ${button.label} 左边界`).toBeGreaterThanOrEqual(metrics.left)
    expect(button.right, `${label} ${button.label} 右边界`).toBeLessThanOrEqual(metrics.right)
    expect(button.top, `${label} ${button.label} 上边界`).toBeGreaterThanOrEqual(metrics.top)
    expect(button.bottom, `${label} ${button.label} 下边界`).toBeLessThanOrEqual(metrics.bottom)
    expect(button.hit, `${label} ${button.label} 被遮挡`).toBe(true)
  }
}

test('确认一次→下载进度→开着设置用提示取消倒计时→ready→重启并安装先倒计时再静默自启', async () => {
  test.setTimeout(180_000)
  const { userData, log } = await tempWorkspace()
  const countdown = 5
  const env = updateEnv(log, {
    CMDPOWER_TEST_UPDATE_DOWNLOAD_MS: '1600',
    CMDPOWER_TEST_UPDATE_COUNTDOWN_SECONDS: String(countdown),
  })
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData, env)
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await ensureNoConnectedTerminal(page)
    const toast = page.getByTestId('update-toast')
    await expect(toast).toBeVisible({ timeout: 15_000 })
    await expect(toast).toHaveAttribute('data-phase', 'available')
    await expect(toast).toContainText('9.9.9')
    await expect(toast.getByRole('button', { name: '确认更新' })).toBeVisible()
    await expect(toast.getByRole('button', { name: '稍后' })).toBeVisible()
    expect(await ops(log, 'download-start')).toEqual([])
    expect(await ops(log, 'install')).toEqual([])

    await toast.getByRole('button', { name: '确认更新' }).click()
    await expect(toast).toHaveAttribute('data-phase', 'downloading')
    await expect(toast).toContainText('正在下载 9.9.9')
    const progress = toast.getByRole('progressbar', { name: '更新下载进度' })
    await expect(progress).toBeVisible()
    await expect.poll(async () => Number((await progress.getAttribute('value')) ?? 0), { timeout: 3000 }).toBeGreaterThan(0)
    await expect.poll(async () => (await ops(log, 'download-start')).length, { timeout: 3000 }).toBe(1)

    await expect(toast).toHaveAttribute('data-phase', 'countdown', { timeout: 8000 })
    await expect(toast).toContainText(/将在 [1-5] 秒后重启安装 9\.9\.9/)
    expect(await ops(log, 'download-done')).toHaveLength(1)
    expect(await ops(log, 'install')).toEqual([])

    const { dialog, panel } = await openAbout(page)
    const status = panel.getByTestId('about-update-status')
    await expect(status).toContainText(`秒后重启安装 9.9.9`)
    await expect(panel.getByRole('button', { name: '取消' })).toBeVisible()
    await expect(panel.getByRole('button', { name: '检查更新' })).toBeDisabled()
    await expect(toast).toHaveAttribute('data-phase', 'countdown')

    // 设置弹框开着时，右下角提示高于遮罩且取消按钮真实可点。
    const toastCancel = toast.getByRole('button', { name: '取消' })
    await expect(toastCancel).toBeVisible()
    expect(
      await toastCancel.evaluate((element) => {
        const box = element.getBoundingClientRect()
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
        return Boolean(hit && element.contains(hit))
      }),
    ).toBe(true)
    await toastCancel.click()
    await expect(toast).toHaveAttribute('data-phase', 'ready')
    await expect(status).toHaveText('新版本 9.9.9 已下载，等待安装')
    await expect(panel.getByRole('button', { name: '重启并安装' })).toBeVisible()
    await expect(panel.getByRole('button', { name: '检查更新' })).toBeEnabled()
    await expect(toast.getByRole('button', { name: '重启并安装' })).toBeVisible()
    await expect(toast.getByRole('button', { name: '稍后' })).toBeVisible()

    // 取消后过了原本的倒计时时限也不调用安装，ready 保留。
    await page.waitForTimeout((countdown + 1) * 1000)
    expect(await ops(log, 'install')).toEqual([])
    await expect(toast).toHaveAttribute('data-phase', 'ready')

    const installStartAt = Date.now()
    await panel.getByRole('button', { name: '重启并安装' }).click()
    await expect(toast).toHaveAttribute('data-phase', 'countdown')
    await expect(status).toContainText(/将在 [1-5] 秒后重启安装 9\.9\.9/)
    await page.waitForTimeout(1500)
    expect(await ops(log, 'install')).toEqual([])
    await expect(status).toHaveText('正在安装 9.9.9', { timeout: 5000 })
    await expect(toast).toHaveAttribute('data-phase', 'installing')
    await expect(toast).toContainText('正在安装 9.9.9')
    const installs = await ops(log, 'install')
    expect(installs).toHaveLength(1)
    expect(installs[0]).toMatchObject({ op: 'install', version: '9.9.9', silent: true, runAfter: true })
    expect(Date.now() - installStartAt).toBeGreaterThanOrEqual(countdown * 1000 - 500)
    await expect(toast.getByRole('button')).toHaveCount(0)
    await expect(panel.getByRole('button', { name: '检查更新' })).toBeDisabled()
    await expect(dialog).toBeVisible()
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('下载中关闭再打开自动更新：完成仍进 ready 不自动安装；手动重启并安装仍走倒计时', async () => {
  test.setTimeout(180_000)
  const { userData, log } = await tempWorkspace()
  const env = updateEnv(log, {
    CMDPOWER_TEST_UPDATE_DOWNLOAD_MS: '5000',
    CMDPOWER_TEST_UPDATE_COUNTDOWN_SECONDS: '3',
  })
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData, env)
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await ensureNoConnectedTerminal(page)
    const toast = page.getByTestId('update-toast')
    await expect(toast).toBeVisible({ timeout: 15_000 })
    await toast.getByRole('button', { name: '确认更新' }).click()
    await expect(toast).toHaveAttribute('data-phase', 'downloading')

    const { panel } = await openAbout(page)
    const toggle = panel.getByLabel('自动更新')
    const status = panel.getByTestId('about-update-status')
    await expect(status).toContainText('正在下载 9.9.9')
    const aboutProgress = panel.getByRole('progressbar', { name: '更新下载进度' })
    await expect(aboutProgress).toBeVisible()
    await expect
      .poll(async () => Number((await aboutProgress.getAttribute('value')) ?? 0), { timeout: 3000 })
      .toBeGreaterThan(0)
    await expect(toggle).toBeChecked()
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    await expect.poll(async () => await readAutoUpdate(userData)).toBe(false)
    await expect(toast).toHaveAttribute('data-phase', 'downloading')
    await toggle.click()
    await expect(toggle).toBeChecked()
    await expect.poll(async () => await readAutoUpdate(userData)).toBe(true)

    await expect(toast).toHaveAttribute('data-phase', 'ready', { timeout: 10_000 })
    await expect(status).toHaveText('新版本 9.9.9 已下载，等待安装')
    await expect(panel.getByRole('button', { name: '重启并安装' })).toBeVisible()
    await page.waitForTimeout(3500)
    await expect(toast).toHaveAttribute('data-phase', 'ready')
    expect(await ops(log, 'download-done')).toHaveLength(1)
    expect(await ops(log, 'install')).toEqual([])

    await toggle.click()
    await expect(toggle).not.toBeChecked()
    await expect.poll(async () => await readAutoUpdate(userData)).toBe(false)
    await panel.getByRole('button', { name: '重启并安装' }).click()
    await expect(toast).toHaveAttribute('data-phase', 'countdown')
    await expect(toast).toContainText(/将在 [1-3] 秒后重启安装 9\.9\.9/)
    await expect(toast).toHaveAttribute('data-phase', 'installing', { timeout: 6000 })
    await expect(status).toHaveText('正在安装 9.9.9')
    const installs = await ops(log, 'install')
    expect(installs).toHaveLength(1)
    expect(installs[0]).toMatchObject({ op: 'install', version: '9.9.9', silent: true, runAfter: true })
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('自动更新关闭时手动检查：按钮为下载并更新，点一次仍倒计时自动安装', async () => {
  test.setTimeout(180_000)
  const { userData, log } = await tempWorkspace()
  const env = updateEnv(log, {
    CMDPOWER_TEST_UPDATE_FIRST_DELAY_MS: '600000',
    CMDPOWER_TEST_UPDATE_DOWNLOAD_MS: '300',
    CMDPOWER_TEST_UPDATE_DOWNLOAD_STEPS: '2',
    CMDPOWER_TEST_UPDATE_COUNTDOWN_SECONDS: '2',
  })
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData, env)
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await ensureNoConnectedTerminal(page)
    const { panel } = await openAbout(page)
    const toggle = panel.getByLabel('自动更新')
    const status = panel.getByTestId('about-update-status')
    const toast = page.getByTestId('update-toast')
    await expect(toggle).toBeChecked()
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    await expect.poll(async () => await readAutoUpdate(userData)).toBe(false)
    expect(await ops(log, 'check')).toEqual([])

    await panel.getByRole('button', { name: '检查更新' }).click()
    await expect(status).toHaveText('发现新版本 9.9.9')
    const downloadAndUpdate = panel.getByRole('button', { name: '下载并更新' })
    await expect(downloadAndUpdate).toBeVisible()
    await expect(panel.getByRole('button', { name: '确认更新' })).toHaveCount(0)
    await expect(toast.getByRole('button', { name: '下载并更新' })).toBeVisible()
    expect(await ops(log, 'download-start')).toEqual([])

    await downloadAndUpdate.click()
    await expect(toast).toHaveAttribute('data-phase', 'downloading')
    await expect(toast).toHaveAttribute('data-phase', 'countdown', { timeout: 5000 })
    await expect(status).toContainText(/将在 [1-2] 秒后重启安装 9\.9\.9/)
    await expect(toggle).not.toBeChecked()
    await expect(toast).toHaveAttribute('data-phase', 'installing', { timeout: 5000 })
    await expect(status).toHaveText('正在安装 9.9.9')
    const installs = await ops(log, 'install')
    expect(installs).toHaveLength(1)
    expect(installs[0]).toMatchObject({ op: 'install', version: '9.9.9', silent: true, runAfter: true })
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('下载失败与安装失败：可读错误和全局重试，不自动循环；重试安装重新倒计时', async () => {
  test.setTimeout(180_000)
  const { userData, log } = await tempWorkspace()
  const env = updateEnv(log, {
    CMDPOWER_TEST_UPDATE_DOWNLOAD_MS: '300',
    CMDPOWER_TEST_UPDATE_DOWNLOAD_STEPS: '2',
    CMDPOWER_TEST_UPDATE_COUNTDOWN_SECONDS: '2',
    CMDPOWER_TEST_UPDATE_FAIL_DOWNLOADS: '1',
    CMDPOWER_TEST_UPDATE_FAIL_INSTALLS: '1',
  })
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData, env)
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await ensureNoConnectedTerminal(page)
    const toast = page.getByTestId('update-toast')
    await expect(toast).toBeVisible({ timeout: 15_000 })
    await toast.getByRole('button', { name: '确认更新' }).click()
    await expect(toast).toHaveAttribute('data-phase', 'error', { timeout: 5000 })
    await expect(toast).toContainText('下载更新失败')
    await expect(toast).toContainText('更新服务异常，请稍后重试')
    await expect(toast).not.toContainText('模拟更新下载失败')
    await expect(toast.getByRole('button', { name: '重试' })).toBeVisible()

    const { panel } = await openAbout(page)
    const status = panel.getByTestId('about-update-status')
    await expect(status).toContainText('下载更新失败')
    await expect(panel.getByRole('button', { name: '重试' })).toBeVisible()
    const errorMetrics = await toastMetrics(toast)
    expectToastContained(errorMetrics, '下载失败提示')
    expect(errorMetrics.dialogs).toBe(1)
    expect(errorMetrics.buttons.map((button) => button.label)).toEqual(['重试'])
    expect(await ops(log, 'download-start')).toHaveLength(1)
    await page.waitForTimeout(700)
    expect(await ops(log, 'download-start')).toHaveLength(1)
    expect(await ops(log, 'install')).toEqual([])

    // 设置弹框开着时，错误提示的全局重试仍可用。
    await toast.getByRole('button', { name: '重试' }).click()
    await expect(toast).toHaveAttribute('data-phase', 'downloading')
    await expect(toast).toHaveAttribute('data-phase', 'countdown', { timeout: 4000 })
    await expect(toast).toHaveAttribute('data-phase', 'error', { timeout: 6000 })
    await expect(toast).toContainText('安装更新失败')
    await expect(status).toContainText('安装更新失败')
    await expect(panel.getByRole('button', { name: '重试' })).toBeVisible()
    expect(await ops(log, 'download-start')).toHaveLength(2)
    expect(await ops(log, 'install')).toHaveLength(1)
    await page.waitForTimeout(700)
    expect(await ops(log, 'install')).toHaveLength(1)

    await panel.getByRole('button', { name: '重试' }).click()
    await expect(toast).toHaveAttribute('data-phase', 'countdown')
    await expect(status).toContainText(/将在 [1-2] 秒后重启安装 9\.9\.9/)
    await page.waitForTimeout(800)
    expect(await ops(log, 'install')).toHaveLength(1)
    await expect(toast).toHaveAttribute('data-phase', 'installing', { timeout: 5000 })
    await expect(status).toHaveText('正在安装 9.9.9')
    const installs = await ops(log, 'install')
    expect(installs).toHaveLength(2)
    expect(installs.every((entry) => entry.silent === true && entry.runAfter === true)).toBe(true)
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('倒计时 UI 在深浅主题与三档尺寸下不溢出不遮挡，可键盘取消；普通退出不安装', async () => {
  test.setTimeout(300_000)
  const { userData, log } = await tempWorkspace()
  const env = updateEnv(log, {
    CMDPOWER_TEST_UPDATE_DOWNLOAD_MS: '400',
    CMDPOWER_TEST_UPDATE_DOWNLOAD_STEPS: '2',
    CMDPOWER_TEST_UPDATE_COUNTDOWN_SECONDS: '90',
  })
  const sizes = ['small', 'medium', 'large'] as const
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData, env)
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await ensureNoConnectedTerminal(page)
    const toast = page.getByTestId('update-toast')
    await expect(toast).toBeVisible({ timeout: 15_000 })
    await toast.getByRole('button', { name: '确认更新' }).click()
    await expect(toast).toHaveAttribute('data-phase', 'countdown', { timeout: 5000 })

    for (const theme of ['dark', 'light'] as const) {
      for (let index = 0; index < sizes.length; index++) {
        const { dialog, panel } = await openAbout(page)
        await dialog.getByRole('tab', { name: '外观' }).click()
        await chooseOption(page, dialog.getByLabel('应用主题'), theme === 'dark' ? '深色' : '浅色')
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        const slider = dialog.getByRole('slider', { name: '尺寸大小' })
        await slider.focus()
        await page.keyboard.press('Home')
        await expect(page.locator('html')).toHaveAttribute('data-ui-size', 'small')
        for (let step = 1; step <= index; step++) {
          await page.keyboard.press('ArrowRight')
          await expect(page.locator('html')).toHaveAttribute('data-ui-size', sizes[step]!)
        }
        await expect(page.locator('html')).toHaveAttribute('data-ui-size', sizes[index]!)

        await dialog.getByRole('tab', { name: '关于CmdPower' }).click()
        const status = panel.getByTestId('about-update-status')
        await expect(status).toContainText('秒后重启安装 9.9.9')
        await expect(status).toBeInViewport()
        await expect(panel.getByRole('button', { name: '取消' })).toBeInViewport()
        await expect(panel.getByRole('button', { name: '检查更新' })).toBeInViewport()
        const overflow = await dialog.evaluate((element) => {
          const dialogBox = element.querySelector('.dialog') as HTMLElement
          const panelBox = element.querySelector('.settings-panel') as HTMLElement
          return {
            dialog: dialogBox.scrollWidth - dialogBox.clientWidth,
            panel: panelBox.scrollWidth - panelBox.clientWidth,
          }
        })
        expect(overflow.dialog, `${theme}/${sizes[index]} 弹框横向溢出`).toBeLessThanOrEqual(1)
        expect(overflow.panel, `${theme}/${sizes[index]} 面板横向溢出`).toBeLessThanOrEqual(1)

        const metrics = await toastMetrics(toast)
        const label = `${theme}/${sizes[index]} 倒计时`
        expectToastContained(metrics, label)
        expect(metrics.dialogs).toBe(1)
        expect(metrics.buttons.map((button) => button.label)).toEqual(['取消'])
        expect(metrics.fontSize, `${label} 字号`).toBeGreaterThanOrEqual(12)
        expect(
          contrastRatio(metrics.ink, metrics.surface),
          `${label} 对比度 ${metrics.ink} on ${metrics.surface}`,
        ).toBeGreaterThanOrEqual(4.5)
        await dialog.getByRole('button', { name: '关闭' }).click()
        await expect(dialog).toBeHidden()
      }
    }

    const { dialog, panel } = await openAbout(page)
    const cancel = toast.getByRole('button', { name: '取消' })
    // 键盘导航到取消：Tab / Shift+Tab 回落后保留可见焦点，Enter 激活。
    await cancel.focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+Tab')
    await expect(cancel).toBeFocused()
    const focusRing = await cancel.evaluate((element) => {
      const style = getComputedStyle(element)
      return { style: style.outlineStyle, width: Number.parseFloat(style.outlineWidth) }
    })
    expect(focusRing.style, '取消按钮应显示键盘焦点轮廓').not.toBe('none')
    expect(focusRing.width).toBeGreaterThanOrEqual(2)
    await page.keyboard.press('Enter')
    await expect(toast).toHaveAttribute('data-phase', 'ready')
    await expect(panel.getByTestId('about-update-status')).toHaveText('新版本 9.9.9 已下载，等待安装')
    await expect(panel.getByRole('button', { name: '重启并安装' })).toBeInViewport()
    await expect(panel.getByRole('button', { name: '检查更新' })).toBeEnabled()
    // ready 的提示与 03 一致位于弹框之下；弹框内已有可操作的重启并安装入口。
    await dialog.getByRole('button', { name: '关闭' }).click()
    await expect(dialog).toBeHidden()

    const readyMetrics = await toastMetrics(toast)
    expectToastContained(readyMetrics, 'light/large ready')
    expect(readyMetrics.buttons.map((button) => button.label)).toEqual(['稍后', '重启并安装'])
    expect(readyMetrics.dialogs).toBe(0)

    // 再次手动重启进入倒计时后普通退出：不调用安装。
    await toast.getByRole('button', { name: '重启并安装' }).click()
    await expect(toast).toHaveAttribute('data-phase', 'countdown')
    expect(await ops(log, 'install')).toEqual([])
    await app.close()
    app = undefined
    expect(await ops(log, 'install')).toEqual([])
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})
