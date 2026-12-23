import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'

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

test('设置分类导航：默认项、键盘切换、草稿提交与固定头部', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-settings-nav-'))
  await mkdir(join(userData, '.ssh'), { recursive: true })
  await writeFile(
    join(userData, '.ssh', 'config'),
    ['Host imported-box', '  HostName 127.0.0.1', '  Port 22', '  User tester', ''].join('\n'),
    'utf8',
  )
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })

    let dialog = await openSettings(page)
    const tablist = dialog.getByRole('tablist', { name: '设置分类' })
    await expect(tablist).toBeVisible()
    const hints = dialog.getByRole('tab', { name: '输入提示' })
    const appearance = dialog.getByRole('tab', { name: '外观' })
    const local = dialog.getByRole('tab', { name: '本地终端' })
    const init = dialog.getByRole('tab', { name: '初始化命令' })
    const about = dialog.getByRole('tab', { name: '关于CmdPower' })
    await expect(tablist.getByRole('tab')).toHaveText(['输入提示', '外观', '本地终端', '初始化命令', '关于CmdPower'])

    await expect(hints).toHaveAttribute('aria-selected', 'true')
    await expect(dialog.getByRole('tabpanel')).toHaveCount(1)
    await expect(dialog.getByLabel('启用输入提示')).toBeVisible()
    await expect(dialog.getByLabel('字号')).toHaveCount(0)

    await appearance.click()
    await expect(appearance).toHaveAttribute('aria-selected', 'true')
    await expect(dialog.getByLabel('字号')).toBeVisible()
    await expect(dialog.getByLabel('启用输入提示')).toHaveCount(0)
    await local.click()
    await expect(dialog.getByLabel('本地 shell 路径')).toBeVisible()
    await init.click()
    await expect(dialog.getByRole('textbox', { name: '初始化命令' })).toBeVisible()
    await about.click()
    await expect(about).toHaveAttribute('aria-selected', 'true')
    await expect(dialog.getByRole('tabpanel')).toHaveAttribute('id', 'settings-panel-about')

    // 键盘：垂直 tabs 的上下键和 Home/End 切类并把焦点带到新分类。
    await hints.click()
    await page.keyboard.press('ArrowDown')
    await expect(appearance).toHaveAttribute('aria-selected', 'true')
    await expect(appearance).toBeFocused()
    await page.keyboard.press('End')
    await expect(about).toHaveAttribute('aria-selected', 'true')
    await expect(about).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(hints).toHaveAttribute('aria-selected', 'true')
    await expect(hints).toBeFocused()
    await page.keyboard.press('End')
    await expect(about).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('ArrowUp')
    await expect(init).toHaveAttribute('aria-selected', 'true')
    await expect(init).toBeFocused()
    await page.keyboard.press('Home')
    await expect(hints).toHaveAttribute('aria-selected', 'true')
    await expect(hints).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(dialog.getByLabel('启用输入提示')).toBeFocused()

    // 头部不放在滚动容器内；给右栏塞入临时高度后，滚到底头部位置不变。
    const structure = await dialog.evaluate((element) => {
      const header = element.querySelector('.dialog__header')
      const body = element.querySelector('.dialog__body')
      const panel = element.querySelector('.settings-panel')
      return {
        headerInsideBody: Boolean(header && body?.contains(header)),
        panelOverflow: panel ? getComputedStyle(panel).overflowY : '',
        bodyOverflow: body ? getComputedStyle(body).overflowY : '',
      }
    })
    expect(structure).toEqual({ headerInsideBody: false, panelOverflow: 'auto', bodyOverflow: 'hidden' })

    await appearance.click()
    const headerBefore = await dialog.locator('.dialog__header').boundingBox()
    await dialog.locator('.settings-panel').evaluate((panel) => {
      const spacer = document.createElement('div')
      spacer.dataset.testSpacer = 'true'
      spacer.style.height = '1200px'
      panel.append(spacer)
      panel.scrollTop = panel.scrollHeight
    })
    expect(await dialog.locator('.settings-panel').evaluate((panel) => panel.scrollTop)).toBeGreaterThan(0)
    const headerAfter = await dialog.locator('.dialog__header').boundingBox()
    expect(headerAfter).toEqual(headerBefore)
    await expect(dialog.getByRole('button', { name: '关闭' })).toBeVisible()

    // 片段草稿直接按 Esc：不先失焦，也要提交并关闭。
    await hints.click()
    const snippets = dialog.getByLabel('用户片段（每行一条，可作为补全候选）')
    await snippets.fill('esc-draft-line')
    await expect(snippets).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()

    dialog = await openSettings(page)
    await expect(dialog.getByRole('tab', { name: '输入提示' })).toHaveAttribute('aria-selected', 'true')
    await expect(dialog.getByLabel('用户片段（每行一条，可作为补全候选）')).toHaveValue('esc-draft-line')

    // × 与切分类也必须提交草稿；dispatchEvent 绕开真实点击先失焦的顺序，专门钉住显式提交。
    const closeSnippets = dialog.getByLabel('用户片段（每行一条，可作为补全候选）')
    await closeSnippets.fill('close-draft-line')
    await expect(closeSnippets).toBeFocused()
    await dialog.getByRole('button', { name: '关闭' }).dispatchEvent('click')
    await expect(dialog).toBeHidden()
    dialog = await openSettings(page)
    const switchSnippets = dialog.getByLabel('用户片段（每行一条，可作为补全候选）')
    await expect(switchSnippets).toHaveValue('close-draft-line')
    await switchSnippets.fill('switch-draft-line')
    await expect(switchSnippets).toBeFocused()
    await dialog.getByRole('tab', { name: '外观' }).dispatchEvent('click')
    await expect(dialog.getByRole('tab', { name: '外观' })).toHaveAttribute('aria-selected', 'true')
    await dialog.getByRole('tab', { name: '输入提示' }).click()
    await expect(dialog.getByLabel('用户片段（每行一条，可作为补全候选）')).toHaveValue('switch-draft-line')

    // 初始化命令同样覆盖 Esc、切分类、× 三条路径。
    await dialog.getByRole('tab', { name: '初始化命令' }).click()
    const initCommand = dialog.getByRole('textbox', { name: '初始化命令' })
    await initCommand.fill('echo esc-init')
    await expect(initCommand).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    dialog = await openSettings(page)
    await expect(dialog.getByRole('tab', { name: '输入提示' })).toHaveAttribute('aria-selected', 'true')
    await dialog.getByRole('tab', { name: '初始化命令' }).click()
    const initAfterEsc = dialog.getByRole('textbox', { name: '初始化命令' })
    await expect(initAfterEsc).toHaveValue('echo esc-init')

    await initAfterEsc.fill('echo switch-draft')
    await expect(initAfterEsc).toBeFocused()
    await dialog.getByRole('tab', { name: '本地终端' }).dispatchEvent('click')
    await expect(dialog.getByRole('tab', { name: '本地终端' })).toHaveAttribute('aria-selected', 'true')
    await dialog.getByRole('tab', { name: '初始化命令' }).click()
    const initAfterSwitch = dialog.getByRole('textbox', { name: '初始化命令' })
    await expect(initAfterSwitch).toHaveValue('echo switch-draft')

    await initAfterSwitch.fill('echo close-init')
    await expect(initAfterSwitch).toBeFocused()
    await dialog.getByRole('button', { name: '关闭' }).dispatchEvent('click')
    await expect(dialog).toBeHidden()
    dialog = await openSettings(page)
    await expect(dialog.getByRole('tab', { name: '输入提示' })).toHaveAttribute('aria-selected', 'true')
    await expect(dialog.getByRole('tabpanel')).toContainText('输入提示')
    await dialog.getByRole('tab', { name: '初始化命令' }).click()
    await expect(dialog.getByRole('textbox', { name: '初始化命令' })).toHaveValue('echo close-init')

    // 减少动效：面板/遮罩不播入场动画，连复用窗口样式的关闭键也不保留过渡。
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    dialog = await openSettings(page)
    const motion = await dialog.evaluate((element) => ({
      scrim: getComputedStyle(element).animationName,
      panel: getComputedStyle(element.querySelector('.dialog') as Element).animationName,
      closeTransition: getComputedStyle(element.querySelector('.dialog__close') as Element).transitionDuration,
    }))
    expect(motion).toEqual({ scrim: 'none', panel: 'none', closeTransition: '0s' })
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})
