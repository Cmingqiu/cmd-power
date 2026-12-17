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

async function openMoveDialog(page: Page) {
  await page.getByTestId('tab-本地终端').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '移动到分组…' }).click()
  const dialog = page.getByRole('dialog', { name: '移动到分组' })
  await expect(dialog).toBeVisible()
  return dialog
}

test('共享弹框外壳：Esc 取消、组字不误关、遮罩不关闭、关闭键与窗口同图标', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-dialog-shell-'))
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    const dialog = await openMoveDialog(page)

    const dialogClosePath = await dialog.getByRole('button', { name: '关闭' }).locator('path').getAttribute('d')
    const windowClosePath = await page.getByTestId('window-close').locator('path').getAttribute('d')
    expect(dialogClosePath).toBe(windowClosePath)
    await dialog.getByRole('button', { name: '关闭' }).hover()
    await expect
      .poll(() => dialog.getByRole('button', { name: '关闭' }).evaluate((el) => getComputedStyle(el).backgroundColor))
      .toBe('rgb(226, 131, 122)')

    // 输入法组字中的 Esc 只取消组字，不能关闭弹框。
    await dialog.evaluate((element) => {
      element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true }))
    })
    await expect(dialog).toBeVisible()

    // 点遮暗的遮罩边缘用于误触保护，不关闭弹框。
    await page.mouse.click(10, 10)
    await expect(dialog).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(page.getByTestId('group-Local')).toContainText('1')
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('长主机列表：头部不随内容滚动，最小窗口下弹框与关闭键仍在视口内', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-dialog-long-'))
  await mkdir(join(userData, '.ssh'), { recursive: true })
  const configLines: string[] = []
  for (let index = 1; index <= 18; index += 1) {
    configLines.push(
      `Host box-${String(index).padStart(2, '0')}`,
      '  HostName 127.0.0.1',
      `  Port ${2200 + index}`,
      '  User tester',
      '',
    )
  }
  await writeFile(join(userData, '.ssh', 'config'), configLines.join('\n'), 'utf8')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await page.getByRole('button', { name: '主机' }).click()
    const dialog = page.getByRole('dialog', { name: '主机管理' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('box-18')).toBeVisible()
    // 等入场动效结束再取头部矩形，否则 150ms 的缩放会让前后差几个像素。
    await page.waitForTimeout(250)

    const header = dialog.locator('.dialog__header')
    const body = dialog.locator('.dialog__body')
    const headerBefore = await header.boundingBox()
    expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    await body.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    expect(await body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    expect(await header.boundingBox()).toEqual(headerBefore)
    await expect(dialog.getByRole('button', { name: '添加主机' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: '关闭' })).toBeVisible()

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(960, 640))
    await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([960, 640])
    await page.waitForTimeout(100)
    await body.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    const parts = [
      dialog.locator('.dialog'),
      header,
      dialog.getByRole('button', { name: '关闭' }),
      dialog.getByRole('button', { name: '添加主机' }),
    ]
    for (const part of parts) {
      const box = await part.boundingBox()
      if (!box) throw new Error('弹框部件没有 boundingBox')
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(960)
      expect(box.y + box.height).toBeLessThanOrEqual(640)
    }
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})
