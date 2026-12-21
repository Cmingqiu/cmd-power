import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { DEFAULT_APP_SETTINGS } from '../../src/shared/ipc'
import { openSettings } from '../helpers/theme-harness'

async function launchFontApp(userData: string): Promise<ElectronApplication> {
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

async function fontFamilyInput(page: Page): Promise<Locator> {
  const settings = await openSettings(page)
  await settings.getByRole('tab', { name: '外观' }).click()
  return settings.getByLabel('字体族')
}

async function savedFontFamily(userData: string): Promise<string | undefined> {
  try {
    const saved = JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8')) as { fontFamily?: string }
    return saved.fontFamily
  } catch {
    return undefined
  }
}

async function terminalFontFamily(page: Page): Promise<string | undefined> {
  return await page.evaluate(
    () => (window as unknown as { __term?: { options: { fontFamily: string } } }).__term?.options.fontFamily,
  )
}

async function reopenFontFamily(page: Page): Promise<Locator> {
  const settings = page.getByRole('dialog', { name: '设置' })
  await settings.getByRole('button', { name: '关闭' }).click()
  await expect(settings).toHaveCount(0)
  const reopened = await fontFamilyInput(page)
  await expect(reopened).toBeVisible()
  return reopened
}

for (const scenario of [
  { name: '退格删完最后一个字符后保持为空，不恢复默认值', run: backspaceToEmpty },
  { name: '中文输入法组合文本只提交最终汉字', run: composeChinese },
] as const) {
  test(scenario.name, async () => {
    test.setTimeout(60_000)
    const userData = await mkdtemp(join(tmpdir(), 'cmdpower-font-input-'))
    let app: ElectronApplication | undefined
    try {
      app = await launchFontApp(userData)
      const page = await app.firstWindow()
      const input = await fontFamilyInput(page)
      await expect(input).toBeVisible({ timeout: 20_000 })
      await scenario.run(page, input, userData)
    } finally {
      await app?.close()
      await rm(userData, { recursive: true, force: true })
    }
  })
}

async function backspaceToEmpty(page: Page, input: Locator, userData: string): Promise<void> {
  await input.fill('AB')
  await expect(input).toHaveValue('AB')
  await expect.poll(() => terminalFontFamily(page)).toBe('AB')

  await page.keyboard.press('Backspace')
  await expect(input).toHaveValue('A')
  await page.keyboard.press('Backspace')
  await expect(input).toHaveValue('')
  await expect.poll(() => savedFontFamily(userData)).toBe('')
  await expect.poll(() => terminalFontFamily(page)).toBe(DEFAULT_APP_SETTINGS.fontFamily)

  const reopened = await reopenFontFamily(page)
  await expect(reopened).toHaveValue('')
}

async function composeChinese(page: Page, input: Locator, userData: string): Promise<void> {
  await input.fill('ABC')
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: 'n', selectionStart: 1, selectionEnd: 1 })
  await expect(input).toHaveValue('ABCn')
  await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 })
  await expect(input).toHaveValue('ABCni')
  await cdp.send('Input.insertText', { text: '你' })
  await cdp.detach()
  await expect(input).toHaveValue('ABC你')
  await expect.poll(() => savedFontFamily(userData)).toBe('ABC你')

  const reopened = await reopenFontFamily(page)
  await expect(reopened).toHaveValue('ABC你')
}
