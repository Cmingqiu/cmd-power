import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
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

async function tempWorkspace(): Promise<{ userData: string; log: string }> {
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-updates-safety-'))
  return { userData, log: join(userData, 'updates.log') }
}

function updateEnv(log: string, overrides: Record<string, string> = {}): Record<string, string> {
  return {
    CMDPOWER_TEST_UPDATE_VERSION: '9.9.9',
    CMDPOWER_TEST_UPDATE_FIRST_DELAY_MS: '100',
    CMDPOWER_TEST_UPDATE_INTERVAL_MS: '600000',
    CMDPOWER_TEST_UPDATE_CHECK_DELAY_MS: '0',
    CMDPOWER_TEST_UPDATE_DOWNLOAD_MS: '500',
    CMDPOWER_TEST_UPDATE_DOWNLOAD_STEPS: '2',
    CMDPOWER_TEST_UPDATE_COUNTDOWN_SECONDS: '30',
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

function safetyDialog(page: Page, next: 'download' | 'install'): Locator {
  return page.getByRole('dialog', { name: next === 'download' ? /仍要更新吗/ : /仍要重启并安装吗/ })
}

function activePanel(page: Page): Locator {
  return page.locator('[data-testid="files-pane"][aria-hidden="false"]')
}

async function waitForPortCount(page: Page, count: number): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __termPorts?: unknown[] }).__termPorts?.length ?? 0), {
      timeout: 20_000,
    })
    .toBeGreaterThanOrEqual(count)
}

async function sendToLatestPort(page: Page, text: string): Promise<void> {
  await page.evaluate((value) => {
    const ports = (window as unknown as { __termPorts?: MessagePort[] }).__termPorts
    const port = ports?.[ports.length - 1]
    if (!port) throw new Error('还没有可用的终端端口')
    port.postMessage({ t: 'input', data: new TextEncoder().encode(value).buffer })
  }, text)
}

test('已连接本地终端触发安全确认：默认焦点稍后、Esc 只关最上层、稍后本次不再弹、再次确认才下载并直接安装', async () => {
  test.setTimeout(180_000)
  const { userData, log } = await tempWorkspace()
  const env = updateEnv(log)
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData, env)
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    const toast = page.getByTestId('update-toast')
    await expect(toast).toBeVisible({ timeout: 15_000 })
    await expect(toast).toHaveAttribute('data-phase', 'available')

    const invalidBlockers = await page.evaluate(async () => {
      const bridge = (
        window as unknown as {
          cmdpower: {
            updates: { setBlockers: (input: unknown) => Promise<{ ok: boolean; code?: string }> }
          }
        }
      ).cmdpower.updates.setBlockers
      return [
        await bridge({ connectedTerminals: -1, unsavedDrafts: 0 }),
        await bridge({ connectedTerminals: 0, unsavedDrafts: 1.5 }),
        await bridge({ connectedTerminals: '1', unsavedDrafts: 0 }),
      ]
    })
    for (const result of invalidBlockers) {
      expect(result).toMatchObject({ ok: false, code: 'E_BAD_INPUT' })
    }

    await toast.getByRole('button', { name: '确认更新' }).click()
    const firstSafety = safetyDialog(page, 'download')
    await expect(firstSafety).toBeVisible()
    await expect(firstSafety.getByRole('button', { name: '稍后' })).toBeFocused()
    await expect(firstSafety).toContainText('已连接的终端会话')
    await expect(firstSafety).toContainText('新版本 9.9.9')
    await expect(firstSafety.getByRole('button', { name: '仍然更新' })).toBeVisible()
    await page.waitForTimeout(300)
    expect(await ops(log, 'download-start')).toEqual([])
    expect(await ops(log, 'install')).toEqual([])

    await firstSafety.getByRole('button', { name: '稍后' }).click()
    await expect(firstSafety).toHaveCount(0)
    await expect(toast).toHaveCount(0)
    await page.waitForTimeout(400)
    await expect(toast).toHaveCount(0)
    expect(await ops(log, 'download-start')).toEqual([])

    const { dialog: settings, panel } = await openAbout(page)
    const status = panel.getByTestId('about-update-status')
    await expect(status).toHaveText('发现新版本 9.9.9')
    const confirm = panel.getByRole('button', { name: '确认更新' })
    await expect(confirm).toBeVisible()
    await expect(confirm).toBeInViewport()

    await confirm.click()
    let safety = safetyDialog(page, 'download')
    await expect(safety).toBeVisible()
    await expect(safety.getByRole('button', { name: '稍后' })).toBeFocused()
    await expect(status).toContainText('等待确认下载')
    await expect(panel.getByRole('button', { name: '确认更新' })).toHaveCount(0)
    await expect(panel.getByRole('button', { name: '检查更新' })).toBeDisabled()
    await expect(toast).toHaveCount(0)
    await safety.getByRole('button', { name: '关闭' }).click()
    await expect(safety).toHaveCount(0)
    await expect(settings).toBeVisible()
    await expect(status).toHaveText('发现新版本 9.9.9')
    await expect(confirm).toBeFocused()

    await confirm.click()
    safety = safetyDialog(page, 'download')
    await expect(safety).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(safety).toHaveCount(0)
    await expect(settings).toBeVisible()
    await expect(status).toHaveText('发现新版本 9.9.9')
    await expect(confirm).toBeFocused()
    expect(await ops(log, 'download-start')).toEqual([])

    await confirm.click()
    safety = safetyDialog(page, 'download')
    await expect(safety).toBeVisible()
    await page.mouse.click(5, 5)
    await expect(safety).toHaveCount(0)
    await expect(settings).toBeVisible()
    await expect(status).toHaveText('发现新版本 9.9.9')
    await expect(confirm).toBeFocused()

    await confirm.click()
    safety = safetyDialog(page, 'download')
    await expect(safety).toBeVisible()
    await expect(safety.getByRole('button', { name: '稍后' })).toBeFocused()
    await safety.getByRole('button', { name: '仍然更新' }).click()
    await expect(safety).toHaveCount(0)
    await expect(toast).toHaveAttribute('data-phase', 'downloading')
    await expect(toast).toHaveAttribute('data-phase', 'installing', { timeout: 10_000 })
    await expect(status).toHaveText('正在安装 9.9.9')
    expect(await ops(log, 'download-start')).toHaveLength(1)
    expect(await ops(log, 'download-done')).toHaveLength(1)
    const installs = await ops(log, 'install')
    expect(installs).toHaveLength(1)
    expect(installs[0]).toMatchObject({ op: 'install', version: '9.9.9', silent: true, runAfter: true })
    await page.waitForTimeout(1200)
    expect(await ops(log, 'install')).toHaveLength(1)
    await expect(page.getByRole('dialog', { name: /仍要/ })).toHaveCount(0)
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('关闭已连接的本地终端后确认更新：无安全框，直接下载并进入倒计时，不调用安装', async () => {
  test.setTimeout(180_000)
  const { userData, log } = await tempWorkspace()
  const env = updateEnv(log, { CMDPOWER_TEST_UPDATE_DOWNLOAD_MS: '300' })
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData, env)
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    const toast = page.getByTestId('update-toast')
    await expect(toast).toBeVisible({ timeout: 15_000 })

    await page.getByRole('button', { name: '关闭 本地终端', exact: true }).click()
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toHaveCount(0)
    await expect(page.locator('[data-status="connected"]')).toHaveCount(0)
    await page.waitForTimeout(200)

    await toast.getByRole('button', { name: '确认更新' }).click()
    await expect(toast).toHaveAttribute('data-phase', 'downloading')
    await expect(toast).toHaveAttribute('data-phase', 'countdown', { timeout: 8000 })
    await expect(toast).toContainText(/将在 [1-9][0-9]* 秒后重启安装 9\.9\.9/)
    await expect(page.getByRole('dialog', { name: /仍要/ })).toHaveCount(0)
    expect(await ops(log, 'download-start')).toHaveLength(1)
    expect(await ops(log, 'install')).toEqual([])

    await app.close()
    app = undefined
    expect(await ops(log, 'install')).toEqual([])
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('下载期间本地文件编辑成未保存草稿：终端断开后仍转 safety(install)，确认后风险仍在也直接安装', async () => {
  test.setTimeout(180_000)
  const { userData, log } = await tempWorkspace()
  const notesPath = join(userData, 'notes.txt')
  await writeFile(notesPath, 'original\n', 'utf8')
  const env = updateEnv(log, {
    CMDPOWER_TEST_UPDATE_DOWNLOAD_MS: '12000',
    CMDPOWER_TEST_UPDATE_DOWNLOAD_STEPS: '4',
  })
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData, env)
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    const toast = page.getByTestId('update-toast')
    await expect(toast).toBeVisible({ timeout: 15_000 })

    // 先关掉已连接的本地终端，让确认更新直接进入下载（无安全框）。
    await page.getByRole('button', { name: '关闭 本地终端', exact: true }).click()
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toHaveCount(0)
    await expect(page.locator('[data-status="connected"]')).toHaveCount(0)
    await page.waitForTimeout(200)
    await toast.getByRole('button', { name: '确认更新' }).click()
    await expect(toast).toHaveAttribute('data-phase', 'downloading')
    await expect(page.getByRole('dialog', { name: /仍要/ })).toHaveCount(0)

    // 下载进行中再开本地终端并编辑本地文件，形成未保存草稿。
    await page.getByRole('button', { name: '主机' }).click()
    await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: '本地终端' }).click()
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    const row = activePanel(page).getByTestId(`tree-row-${notesPath}`)
    await expect(row).toBeVisible({ timeout: 20_000 })
    await row.dblclick()
    const fileDialog = page.getByRole('dialog', { name: 'notes.txt' })
    await expect(fileDialog).toBeVisible()
    await fileDialog.getByRole('button', { name: '编辑', exact: true }).click()
    const editor = fileDialog.getByRole('textbox', { name: '文件内容' })
    await editor.fill('changed, not saved\n')
    await expect(fileDialog.getByRole('button', { name: '保存', exact: true })).toBeEnabled()

    // 退出 shell 后已连接终端归零，只剩未保存草稿这一项风险。
    await waitForPortCount(page, 2)
    await sendToLatestPort(page, 'exit\r')
    await expect(page.locator('[data-status="closed"]')).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(200)
    await expect(toast).toHaveAttribute('data-phase', 'downloading')
    expect(await ops(log, 'install')).toEqual([])

    const safety = safetyDialog(page, 'install')
    await expect(safety).toBeVisible({ timeout: 15_000 })
    await expect(safety.getByRole('button', { name: '稍后' })).toBeFocused()
    await expect(safety).toContainText('未保存的修改')
    await expect(safety).not.toContainText('已连接的终端会话')
    await expect(safety.getByRole('button', { name: '仍然重启并安装' })).toBeVisible()
    await expect(toast).toHaveCount(0)
    expect(await ops(log, 'download-start')).toHaveLength(1)
    expect(await ops(log, 'install')).toEqual([])

    await safety.getByRole('button', { name: '仍然重启并安装' }).click()
    await expect(toast).toHaveAttribute('data-phase', 'installing', { timeout: 10_000 })
    await expect(page.getByRole('dialog', { name: /仍要/ })).toHaveCount(0)
    expect(await ops(log, 'download-start')).toHaveLength(1)
    expect(await ops(log, 'install')).toHaveLength(1)
    await expect(editor).toHaveValue('changed, not saved\n')
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('安全确认框在深浅主题与三档尺寸下不溢出不遮挡，默认焦点始终在稍后', async () => {
  test.setTimeout(300_000)
  const { userData, log } = await tempWorkspace()
  const env = updateEnv(log)
  const sizes = ['small', 'medium', 'large'] as const
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData, env)
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('update-toast')).toBeVisible({ timeout: 15_000 })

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
        const confirm = panel.getByRole('button', { name: '确认更新' })
        await confirm.click()
        const safety = safetyDialog(page, 'download')
        await expect(safety).toBeVisible()
        await page.waitForTimeout(250)
        const label = `${theme}/${sizes[index]}`
        await expect(safety.getByRole('button', { name: '稍后' }), label).toBeFocused()
        await expect(safety.getByRole('button', { name: '稍后' }), label).toBeInViewport()
        await expect(safety.getByRole('button', { name: '仍然更新' }), label).toBeInViewport()
        const metrics = await safety.evaluate((backdrop) => {
          const dialogBox = backdrop.querySelector('.dialog') as HTMLElement
          const body = backdrop.querySelector('.dialog__body') as HTMLElement
          const box = dialogBox.getBoundingClientRect()
          const buttons = [...dialogBox.querySelectorAll('button')].map((button) => {
            const rect = button.getBoundingClientRect()
            const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
            return {
              text: button.getAttribute('aria-label') ?? button.textContent?.trim() ?? '',
              inside:
                rect.left >= box.left &&
                rect.right <= box.right &&
                rect.top >= box.top &&
                rect.bottom <= box.bottom,
              hit: Boolean(hit && button.contains(hit)),
            }
          })
          return {
            viewportWidth: innerWidth,
            viewportHeight: innerHeight,
            left: box.left,
            top: box.top,
            right: box.right,
            bottom: box.bottom,
            dialogOverflowX: dialogBox.scrollWidth - dialogBox.clientWidth,
            bodyOverflowX: body.scrollWidth - body.clientWidth,
            buttons,
            text: dialogBox.textContent ?? '',
          }
        })
        expect(metrics.left, `${label} 左边界`).toBeGreaterThanOrEqual(0)
        expect(metrics.top, `${label} 上边界`).toBeGreaterThanOrEqual(0)
        expect(metrics.right, `${label} 右边界`).toBeLessThanOrEqual(metrics.viewportWidth)
        expect(metrics.bottom, `${label} 下边界`).toBeLessThanOrEqual(metrics.viewportHeight)
        expect(metrics.dialogOverflowX, `${label} 弹框横向溢出`).toBeLessThanOrEqual(1)
        expect(metrics.bodyOverflowX, `${label} 内容横向溢出`).toBeLessThanOrEqual(1)
        expect(metrics.text, label).toContain('已连接的终端会话')
        expect(metrics.buttons.map((button) => button.text), label).toEqual(
          expect.arrayContaining(['稍后', '仍然更新', '关闭']),
        )
        for (const button of metrics.buttons) {
          expect(button.inside, `${label} ${button.text} 越界`).toBe(true)
          expect(button.hit, `${label} ${button.text} 被遮挡`).toBe(true)
        }

        await page.keyboard.press('Escape')
        await expect(safety).toHaveCount(0)
        await expect(dialog).toBeVisible()
        await dialog.getByRole('button', { name: '关闭' }).click()
        await expect(dialog).toBeHidden()
      }
    }
    expect(await ops(log, 'download-start')).toEqual([])
    expect(await ops(log, 'install')).toEqual([])
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('倒计时中出现新连接的终端：立即转 safety(install)，取消按钮与倒计时提示消失，确认后直接安装', async () => {
  test.setTimeout(180_000)
  const { userData, log } = await tempWorkspace()
  const env = updateEnv(log, { CMDPOWER_TEST_UPDATE_DOWNLOAD_MS: '300' })
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData, env)
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    const toast = page.getByTestId('update-toast')
    await expect(toast).toBeVisible({ timeout: 15_000 })

    await page.getByRole('button', { name: '关闭 本地终端', exact: true }).click()
    await expect(page.locator('[data-status="connected"]')).toHaveCount(0)
    await page.waitForTimeout(200)
    await toast.getByRole('button', { name: '确认更新' }).click()
    await expect(toast).toHaveAttribute('data-phase', 'downloading')
    await expect(toast).toHaveAttribute('data-phase', 'countdown', { timeout: 8000 })
    await expect(toast.getByRole('button', { name: '取消' })).toBeVisible()
    expect(await ops(log, 'install')).toEqual([])

    await page.getByRole('button', { name: '主机' }).click()
    await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: '本地终端' }).click()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })

    const safety = safetyDialog(page, 'install')
    await expect(safety).toBeVisible({ timeout: 10_000 })
    await expect(safety.getByRole('button', { name: '稍后' })).toBeFocused()
    await expect(safety).toContainText('已连接的终端会话')
    await expect(safety.getByRole('button', { name: '仍然重启并安装' })).toBeVisible()
    await expect(safety.getByRole('button', { name: '取消' })).toHaveCount(0)
    await expect(toast).toHaveCount(0)
    await page.waitForTimeout(800)
    expect(await ops(log, 'install')).toEqual([])

    await safety.getByRole('button', { name: '仍然重启并安装' }).click()
    await expect(toast).toHaveAttribute('data-phase', 'installing', { timeout: 5000 })
    await expect(page.getByRole('dialog', { name: /仍要/ })).toHaveCount(0)
    const installs = await ops(log, 'install')
    expect(installs).toHaveLength(1)
    expect(installs[0]).toMatchObject({ op: 'install', version: '9.9.9', silent: true, runAfter: true })
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})
