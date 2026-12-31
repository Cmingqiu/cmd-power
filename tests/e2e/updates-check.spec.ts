import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { contrastRatio } from '../helpers/theme-harness'
import { chooseOption } from '../helpers/select'

type CheckLogEntry = { op: string; index: number; outcome: string; version?: string }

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

async function openSettings(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: '设置' }).click()
  const dialog = page.getByRole('dialog', { name: '设置' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function openAbout(page: Page): Promise<Locator> {
  const dialog = await openSettings(page)
  await dialog.getByRole('tab', { name: '关于CmdPower' }).click()
  await expect(dialog.getByRole('tabpanel', { name: '关于CmdPower' })).toBeVisible()
  return dialog
}

async function readChecks(logPath: string): Promise<CheckLogEntry[]> {
  try {
    const raw = await readFile(logPath, 'utf8')
    return raw
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as CheckLogEntry)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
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
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-updates-'))
  return { userData, log: join(userData, 'update-checks.log') }
}

test('更新检查：默认开启自动检查并按周期检查；关闭后停止自动请求且手动可用；重开恢复；重启保持关闭', async () => {
  test.setTimeout(180_000)
  const { userData, log } = await tempWorkspace()
  const env = {
    CMDPOWER_TEST_UPDATE_VERSION: 'none',
    CMDPOWER_TEST_UPDATE_FIRST_DELAY_MS: '100',
    CMDPOWER_TEST_UPDATE_INTERVAL_MS: '900',
    CMDPOWER_TEST_UPDATE_CHECK_DELAY_MS: '350',
    CMDPOWER_TEST_UPDATE_LOG: log,
  }
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData, env)
    let page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })

    // 默认开启：无需手动点，首检延迟后自动请求，并在假模式缩短的周期内继续检查。
    await expect.poll(async () => (await readChecks(log)).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(3)
    let dialog = await openAbout(page)
    let panel = dialog.getByRole('tabpanel', { name: '关于CmdPower' })
    let status = panel.getByTestId('about-update-status')
    const toggle = panel.getByLabel('自动更新')
    const checkButton = panel.getByRole('button', { name: '检查更新' })
    await expect(toggle).toBeChecked()
    await expect(status).toHaveText('已是最新')

    // 关闭：设置持久化成功后主进程清除定时器，之后一段时间不再自动请求。
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    await expect.poll(async () => await readAutoUpdate(userData)).toBe(false)
    await page.waitForTimeout(150)
    const pausedAt = (await readChecks(log)).length
    await page.waitForTimeout(1200)
    expect((await readChecks(log)).length).toBe(pausedAt)

    // 自动更新关闭时手动检查仍可用；检查中按钮禁用且关于页显示检查中。
    await checkButton.click()
    await expect(status).toHaveText('正在检查更新…')
    await expect(checkButton).toBeDisabled()
    await expect(status).toHaveText('已是最新')
    await expect(checkButton).toBeEnabled()
    await expect.poll(async () => (await readChecks(log)).length).toBe(pausedAt + 1)

    // 重新打开：按同一节奏恢复首次延迟检查与周期检查。
    await toggle.click()
    await expect(toggle).toBeChecked()
    await expect.poll(async () => await readAutoUpdate(userData)).toBe(true)
    await expect.poll(async () => (await readChecks(log)).length, { timeout: 5_000 }).toBeGreaterThanOrEqual(pausedAt + 2)

    // 再次关闭并等稳定后退出；重启读取持久化的关闭状态，启动后不发任何自动请求。
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    await expect.poll(async () => await readAutoUpdate(userData)).toBe(false)
    await page.waitForTimeout(1200)
    const closedAt = (await readChecks(log)).length
    await dialog.getByRole('button', { name: '关闭' }).click()
    await expect(dialog).toBeHidden()
    await app.close()
    app = undefined

    app = await launch(userData, env)
    page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await page.waitForTimeout(1200)
    expect((await readChecks(log)).length).toBe(closedAt)
    dialog = await openAbout(page)
    panel = dialog.getByRole('tabpanel', { name: '关于CmdPower' })
    status = panel.getByTestId('about-update-status')
    await expect(panel.getByLabel('自动更新')).not.toBeChecked()
    await expect(status).toHaveText('空闲')
    await panel.getByRole('button', { name: '检查更新' }).click()
    await expect(status).toHaveText('已是最新')
    await expect.poll(async () => (await readChecks(log)).length).toBe(closedAt + 1)
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('自动发现新版本：关于页显示版本与状态、右下角提示不抢焦点；稍后按版本去重且不影响关于页；手动检查可再次展示；重启再提醒', async () => {
  test.setTimeout(180_000)
  const { userData, log } = await tempWorkspace()
  const env = {
    CMDPOWER_TEST_UPDATE_VERSION: '9.9.9',
    CMDPOWER_TEST_UPDATE_FIRST_DELAY_MS: '100',
    CMDPOWER_TEST_UPDATE_INTERVAL_MS: '600000',
    CMDPOWER_TEST_UPDATE_CHECK_DELAY_MS: '400',
    CMDPOWER_TEST_UPDATE_LOG: log,
  }
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData, env)
    let page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    const toast = page.getByTestId('update-toast')
    await expect(toast).toBeVisible({ timeout: 15_000 })
    await expect(toast).toContainText('9.9.9')
    const later = toast.getByRole('button', { name: '稍后' })
    await expect(later).toBeVisible()
    // 提示出现时不自动抢焦点。
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="update-toast"]')))).toBe(
      false,
    )
    await expect.poll(async () => (await readChecks(log)).length).toBe(1)
    await page.waitForTimeout(700)
    expect((await readChecks(log)).length).toBe(1)
    await expect(toast).toBeVisible()

    let dialog = await openAbout(page)
    let panel = dialog.getByRole('tabpanel', { name: '关于CmdPower' })
    let status = panel.getByTestId('about-update-status')
    await expect(status).toHaveText('发现新版本 9.9.9')
    await dialog.getByRole('button', { name: '关闭' }).click()
    await expect(dialog).toBeHidden()

    // 点稍后只隐藏本次运行的应用内提示；关于页状态保持，自动定时不会重复弹。
    await later.click()
    await expect(toast).toHaveCount(0)
    dialog = await openAbout(page)
    panel = dialog.getByRole('tabpanel', { name: '关于CmdPower' })
    status = panel.getByTestId('about-update-status')
    await expect(status).toHaveText('发现新版本 9.9.9')
    await page.waitForTimeout(600)
    expect((await readChecks(log)).length).toBe(1)
    await expect(toast).toHaveCount(0)

    // 手动检查清掉稍后状态：同版本仍可用时关于页重新显示发现新版，提示再次出现。
    const checkButton = panel.getByRole('button', { name: '检查更新' })
    await checkButton.click()
    await expect(status).toHaveText('正在检查更新…')
    await expect(checkButton).toBeDisabled()
    await expect(status).toHaveText('发现新版本 9.9.9')
    await expect(toast).toBeVisible()
    await dialog.getByRole('button', { name: '关闭' }).click()
    await expect(dialog).toBeHidden()
    await expect(toast).toBeVisible()
    await expect.poll(async () => (await readChecks(log)).length).toBe(2)
    await later.click()
    await expect(toast).toHaveCount(0)
    await page.waitForTimeout(600)
    expect((await readChecks(log)).length).toBe(2)
    await app.close()
    app = undefined

    // 下次启动：同版本重新提醒（稍后只在本次运行有效）。
    app = await launch(userData, env)
    page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('update-toast')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('update-toast')).toContainText('9.9.9')
    await expect.poll(async () => (await readChecks(log)).length).toBe(3)
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('自动检查失败不弹窗，只在关于页显示可读错误并可手动重试成功', async () => {
  test.setTimeout(180_000)
  const { userData, log } = await tempWorkspace()
  const env = {
    CMDPOWER_TEST_UPDATE_VERSION: '9.9.9',
    CMDPOWER_TEST_UPDATE_FAIL_CHECKS: '1',
    CMDPOWER_TEST_UPDATE_FIRST_DELAY_MS: '100',
    CMDPOWER_TEST_UPDATE_INTERVAL_MS: '600000',
    CMDPOWER_TEST_UPDATE_CHECK_DELAY_MS: '150',
    CMDPOWER_TEST_UPDATE_LOG: log,
  }
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData, env)
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await expect.poll(async () => (await readChecks(log)).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(1)
    await page.waitForTimeout(400)
    await expect(page.getByTestId('update-toast')).toHaveCount(0)

    const dialog = await openAbout(page)
    const panel = dialog.getByRole('tabpanel', { name: '关于CmdPower' })
    const status = panel.getByTestId('about-update-status')
    await expect(status).toContainText('检查更新失败')
    await expect(status).toContainText('无法连接更新服务器')
    await expect(page.getByTestId('update-toast')).toHaveCount(0)
    const retry = panel.getByRole('button', { name: '检查更新' })
    await expect(retry).toBeEnabled()
    await retry.click()
    await expect(status).toHaveText('发现新版本 9.9.9', { timeout: 5_000 })
    await expect(page.getByTestId('update-toast')).toBeVisible()
    await expect.poll(async () => (await readChecks(log)).length).toBe(2)
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('待处理更新期间后台自动检查失败：关于页保留待处理状态并显示错误，toast 不显示，手动检查成功清除错误', async () => {
  test.setTimeout(180_000)
  const { userData, log } = await tempWorkspace()
  const env = {
    CMDPOWER_TEST_UPDATE_VERSION: '9.9.9',
    CMDPOWER_TEST_UPDATE_FIRST_DELAY_MS: '100',
    CMDPOWER_TEST_UPDATE_INTERVAL_MS: '8000',
    CMDPOWER_TEST_UPDATE_CHECK_DELAY_MS: '0',
    CMDPOWER_TEST_UPDATE_FAIL_CHECK_INDEX: '2',
    CMDPOWER_TEST_UPDATE_LOG: log,
  }
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData, env)
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    const toast = page.getByTestId('update-toast')
    await expect(toast).toBeVisible({ timeout: 15_000 })
    await expect(toast).toHaveAttribute('data-phase', 'available')
    await expect.poll(async () => (await readChecks(log)).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(2)
    expect((await readChecks(log)).some((entry) => entry.outcome === 'error')).toBe(true)

    const dialog = await openAbout(page)
    const panel = dialog.getByRole('tabpanel', { name: '关于CmdPower' })
    const status = panel.getByTestId('about-update-status')
    const checkError = panel.getByTestId('about-update-check-error')
    await expect(status).toHaveText('发现新版本 9.9.9')
    await expect(checkError).toBeVisible()
    await expect(checkError).toContainText('检查更新失败：无法连接更新服务器，请检查网络后重试')
    await expect(checkError).toBeInViewport()
    await expect(panel.getByRole('button', { name: '确认更新' })).toBeVisible()
    await expect(panel.getByRole('button', { name: '检查更新' })).toBeEnabled()

    // 后台错误只进入关于页，不进入右下角提示，也不改变阶段与版本。
    await expect(toast).toBeVisible()
    await expect(toast).toHaveAttribute('data-phase', 'available')
    await expect(toast).toContainText('发现新版本 9.9.9')
    await expect(toast).not.toContainText('检查更新失败')
    await expect(toast).not.toContainText('无法连接更新服务器')

    // 手动检查成功：错误消失，待处理状态保留，同版本不重复推送提示。
    await panel.getByRole('button', { name: '检查更新' }).click()
    await expect(checkError).toHaveCount(0)
    await expect(status).toHaveText('发现新版本 9.9.9')
    await expect(panel.getByRole('button', { name: '确认更新' })).toBeVisible()
    await expect.poll(async () => (await readChecks(log)).length, { timeout: 5000 }).toBeGreaterThanOrEqual(3)
    await expect(toast).toBeVisible()
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('应用内更新提示：深浅主题与三档尺寸下可读、不溢出且不被普通界面遮挡', async () => {
  test.setTimeout(180_000)
  const { userData, log } = await tempWorkspace()
  const env = {
    CMDPOWER_TEST_UPDATE_VERSION: '9.9.9',
    CMDPOWER_TEST_UPDATE_FIRST_DELAY_MS: '100',
    CMDPOWER_TEST_UPDATE_INTERVAL_MS: '600000',
    CMDPOWER_TEST_UPDATE_CHECK_DELAY_MS: '0',
    CMDPOWER_TEST_UPDATE_LOG: log,
  }
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData, env)
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('update-toast')).toBeVisible({ timeout: 15_000 })
    const sizes = ['small', 'medium', 'large'] as const

    for (const theme of ['dark', 'light'] as const) {
      for (let index = 0; index < sizes.length; index++) {
        const dialog = await openSettings(page)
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
        await dialog.getByRole('button', { name: '关闭' }).click()
        await expect(dialog).toBeHidden()

        const toast = page.getByTestId('update-toast')
        await expect(toast).toBeVisible()
        const metrics = await toast.evaluate((element) => {
          const rect = element.getBoundingClientRect()
          const button = element.querySelector('button')?.getBoundingClientRect()
          const buttons = [...element.querySelectorAll('button')].map((item) => {
            const box = item.getBoundingClientRect()
            const buttonHit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
            return {
              text: item.textContent?.trim() ?? '',
              inside:
                box.left >= rect.left &&
                box.right <= rect.right &&
                box.top >= rect.top &&
                box.bottom <= rect.bottom,
              hit: Boolean(buttonHit && item.contains(buttonHit)),
              pointerEvents: getComputedStyle(item).pointerEvents,
            }
          })
          const textElement = element.querySelector('.update-toast__text')
          const textRect = textElement?.getBoundingClientRect()
          const style = textElement ? getComputedStyle(textElement) : null
          const rootStyle = getComputedStyle(document.documentElement)
          const textHit = textRect
            ? document.elementFromPoint(textRect.left + textRect.width / 2, textRect.top + textRect.height / 2)
            : null
          const outside = document.elementFromPoint(Math.max(0, rect.left - 32), rect.top + rect.height / 2)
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
            surface: rootStyle.getPropertyValue('--bg-raised').trim(),
            fontSize: style ? Number.parseFloat(style.fontSize) : 0,
            rootPointerEvents: getComputedStyle(element).pointerEvents,
            bodyPointerEvents: element.querySelector('.update-toast__body')
              ? getComputedStyle(element.querySelector('.update-toast__body')!).pointerEvents
              : '',
            textPointerEvents: style?.pointerEvents ?? '',
            text: textElement?.textContent ?? '',
            buttonText: element.querySelector('button')?.textContent ?? '',
            buttonInside: Boolean(
              button &&
                button.left >= rect.left &&
                button.right <= rect.right &&
                button.top >= rect.top &&
                button.bottom <= rect.bottom,
            ),
            textInside: Boolean(
              textRect &&
                textRect.left >= rect.left &&
                textRect.right <= rect.right &&
                textRect.top >= rect.top &&
                textRect.bottom <= rect.bottom,
            ),
            textHitToast: Boolean(textHit && element.contains(textHit)),
            outsideFree: Boolean(outside && !element.contains(outside)),
            dialogCount: document.querySelectorAll('.dialog-backdrop').length,
            buttons,
          }
        })
        expect(metrics.left, `${theme}/${sizes[index]} 左边界`).toBeGreaterThanOrEqual(0)
        expect(metrics.top, `${theme}/${sizes[index]} 上边界`).toBeGreaterThanOrEqual(0)
        expect(metrics.right, `${theme}/${sizes[index]} 右边界`).toBeLessThanOrEqual(metrics.viewportWidth)
        expect(metrics.bottom, `${theme}/${sizes[index]} 下边界`).toBeLessThanOrEqual(metrics.viewportHeight)
        expect(metrics.scrollWidth, `${theme}/${sizes[index]} 横向溢出`).toBeLessThanOrEqual(metrics.clientWidth + 1)
        expect(metrics.scrollHeight, `${theme}/${sizes[index]} 纵向溢出`).toBeLessThanOrEqual(metrics.clientHeight + 1)
        expect(metrics.text).toContain('9.9.9')
        expect(metrics.buttonText).toBe('稍后')
        expect(metrics.buttonInside).toBe(true)
        expect(metrics.buttons.map((item) => item.text)).toEqual(['稍后', '确认更新'])
        expect(metrics.rootPointerEvents, `${theme}/${sizes[index]} 容器穿透`).toBe('none')
        expect(metrics.bodyPointerEvents, `${theme}/${sizes[index]} 非交互内容穿透`).toBe('none')
        expect(metrics.textPointerEvents, `${theme}/${sizes[index]} 文案穿透`).toBe('none')
        expect(metrics.textHitToast, `${theme}/${sizes[index]} 提示文案拦截终端命中`).toBe(false)
        for (const button of metrics.buttons) {
          expect(button.inside, `${theme}/${sizes[index]} ${button.text} 越界`).toBe(true)
          expect(button.hit, `${theme}/${sizes[index]} ${button.text} 被遮挡`).toBe(true)
          expect(button.pointerEvents, `${theme}/${sizes[index]} ${button.text} 可点击`).toBe('auto')
        }
        expect(metrics.textInside).toBe(true)
        expect(metrics.outsideFree).toBe(true)
        expect(metrics.dialogCount).toBe(0)
        expect(metrics.fontSize, `${theme}/${sizes[index]} 字号`).toBeGreaterThanOrEqual(12)
        expect(
          contrastRatio(metrics.ink, metrics.surface),
          `${theme}/${sizes[index]} 提示文字对比度 ${metrics.ink} on ${metrics.surface}`,
        ).toBeGreaterThanOrEqual(4.5)
      }
    }
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})
