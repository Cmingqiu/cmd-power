import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { chooseOption } from '../helpers/select'

async function launch(userData: string): Promise<ElectronApplication> {
  return await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      USERPROFILE: userData,
      HOME: userData,
    },
  })
}

async function openSettings(page: Page) {
  await page.getByRole('button', { name: '设置' }).click()
  const dialog = page.getByRole('dialog', { name: '设置' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function openAbout(page: Page) {
  const dialog = await openSettings(page)
  await dialog.getByRole('tab', { name: '关于CmdPower' }).click()
  return dialog
}

async function readAutoUpdate(userData: string): Promise<unknown> {
  const raw = JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8')) as { autoUpdate?: unknown }
  return raw.autoUpdate
}

test('关于CmdPower：名称、当前版本与自动更新开关；默认开启，关闭即落盘且重开与重启后保持', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-settings-about-'))
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData)
    let page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    // 版本与应用名称来自主进程应用信息，不在渲染层写死。
    const info = await app.evaluate(({ app }) => ({ name: app.getName(), version: app.getVersion() }))

    let dialog = await openAbout(page)
    let panel = dialog.getByRole('tabpanel', { name: '关于CmdPower' })
    await expect(panel.getByText('应用名称', { exact: true })).toBeVisible()
    await expect(panel.getByText('当前版本', { exact: true })).toBeVisible()
    await expect(panel.getByTestId('about-app-name')).toHaveText(info.name)
    await expect(panel.getByTestId('about-version')).toHaveText(info.version)
    const toggle = panel.getByRole('switch', { name: '自动更新' })
    await expect(toggle).toBeVisible()
    await expect(toggle).toBeChecked()
    await expect(panel.getByRole('checkbox')).toHaveCount(0)

    // 本页只放应用信息、自动更新开关、更新状态与手动检查；没有外链、反馈、第三方许可或不可用的确认按钮。
    await expect(panel.getByRole('button')).toHaveCount(1)
    await expect(panel.getByRole('button', { name: '检查更新' })).toBeVisible()
    await expect(panel.getByTestId('about-update-status')).toBeVisible()
    await expect(panel.getByTestId('about-update-status')).not.toBeEmpty()
    await expect(panel.locator('a')).toHaveCount(0)
    const panelText = await panel.innerText()
    for (const forbidden of ['反馈', '许可']) {
      expect(panelText, `关于面板不应包含「${forbidden}」`).not.toContain(forbidden)
    }

    // 受控开关要等 IPC 写完并回流，所以用 click 再断言状态。
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    await expect.poll(async () => await readAutoUpdate(userData)).toBe(false)

    // 同一次运行里关闭再打开设置，开关仍保持关闭。
    await dialog.getByRole('button', { name: '关闭' }).click()
    await expect(dialog).toBeHidden()
    dialog = await openAbout(page)
    panel = dialog.getByRole('tabpanel', { name: '关于CmdPower' })
    await expect(panel.getByRole('switch', { name: '自动更新' })).not.toBeChecked()
    await expect(panel.getByTestId('about-app-name')).toHaveText(info.name)
    await expect(panel.getByTestId('about-version')).toHaveText(info.version)
    await dialog.getByRole('button', { name: '关闭' }).click()
    await expect(dialog).toBeHidden()
    await app.close()
    app = undefined

    // 重启后仍是关闭，settings.json 中为布尔 false。
    app = await launch(userData)
    page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    dialog = await openAbout(page)
    panel = dialog.getByRole('tabpanel', { name: '关于CmdPower' })
    await expect(panel.getByRole('switch', { name: '自动更新' })).not.toBeChecked()
    expect(await readAutoUpdate(userData)).toBe(false)

    // 重新开启同样立即写入。
    await panel.getByRole('switch', { name: '自动更新' }).click()
    await expect(panel.getByRole('switch', { name: '自动更新' })).toBeChecked()
    await expect.poll(async () => await readAutoUpdate(userData)).toBe(true)
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('关于CmdPower：深浅主题与三档尺寸下不溢出且名称、版本、状态、开关与检查按钮完整可见', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-settings-about-layout-'))
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData)
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    const dialog = await openSettings(page)
    const appearanceTab = dialog.getByRole('tab', { name: '外观' })
    const aboutTab = dialog.getByRole('tab', { name: '关于CmdPower' })
    const themeSelect = dialog.getByLabel('应用主题')
    const slider = dialog.getByRole('slider', { name: '尺寸大小' })
    const sizes = ['small', 'medium', 'large'] as const

    for (const theme of ['dark', 'light'] as const) {
      await appearanceTab.click()
      await chooseOption(page, themeSelect, theme === 'dark' ? '深色' : '浅色')
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)

      for (let index = 0; index < sizes.length; index++) {
        await appearanceTab.click()
        await slider.focus()
        await page.keyboard.press('Home')
        await expect(page.locator('html')).toHaveAttribute('data-ui-size', 'small')
        for (let step = 1; step <= index; step++) {
          await page.keyboard.press('ArrowRight')
          await expect(page.locator('html')).toHaveAttribute('data-ui-size', sizes[step]!)
        }
        await expect(page.locator('html')).toHaveAttribute('data-ui-size', sizes[index]!)

        await aboutTab.click()
        const panel = dialog.getByRole('tabpanel', { name: '关于CmdPower' })
        await expect(panel.getByTestId('about-version')).toHaveText(/^\d+\.\d+\.\d+/)
        await expect(panel.getByTestId('about-app-name')).toBeInViewport()
        await expect(panel.getByTestId('about-version')).toBeInViewport()
        await expect(panel.getByRole('switch', { name: '自动更新' })).toBeInViewport()
        await expect(panel.getByTestId('about-update-status')).toBeInViewport()
        await expect(panel.getByRole('button', { name: '检查更新' })).toBeInViewport()
        await expect(panel.getByText('应用名称', { exact: true })).toBeInViewport()
        await expect(panel.getByText('当前版本', { exact: true })).toBeInViewport()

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
      }
    }
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})
