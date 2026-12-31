import { _electron as electron, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { chooseOption } from './select'

export type ThemeName = 'dark' | 'light'

export type LaunchThemeOptions = {
  home?: string
  env?: Record<string, string>
}

/** 启动真实 Electron 应用；主题相关用例统一使用同一份隔离环境。 */
export async function launchThemeApp(
  userData: string,
  options: LaunchThemeOptions = {},
): Promise<ElectronApplication> {
  const home = options.home ?? userData
  return await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      USERPROFILE: home,
      HOME: home,
      ...options.env,
    },
  })
}

export async function openSettings(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: '设置' }).click()
  const dialog = page.getByRole('dialog', { name: '设置' })
  await expect(dialog).toBeVisible()
  return dialog
}

export async function closeSettings(dialog: Locator): Promise<void> {
  await dialog.getByRole('button', { name: '关闭' }).click()
  await expect(dialog).toHaveCount(0)
}

/**
 * 在「外观」里选择应用主题并等根主题生效。
 * 设置弹框已打开时直接复用；默认保留打开，需要时由调用方关闭。
 */
export async function selectTheme(
  page: Page,
  theme: ThemeName,
  options: { close?: boolean } = {},
): Promise<Locator> {
  const existing = page.getByRole('dialog', { name: '设置' })
  const dialog = (await existing.count()) > 0 ? existing : await openSettings(page)
  const tab = dialog.getByRole('tab', { name: '外观' })
  if ((await tab.getAttribute('aria-selected')) !== 'true') {
    await tab.click()
    await expect(tab).toHaveAttribute('aria-selected', 'true')
  }
  await chooseOption(page, dialog.getByLabel('应用主题'), theme === 'dark' ? '深色' : '浅色')
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  if (options.close) await closeSettings(dialog)
  return dialog
}

export async function focusByKeyboard(page: Page, target: string | Locator): Promise<void> {
  const locator = typeof target === 'string' ? page.locator(target) : target
  await locator.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(locator).toBeFocused()
}

export async function readTokens(page: Page, names: readonly string[]): Promise<Record<string, string>> {
  return await page.evaluate((tokenNames) => {
    const style = getComputedStyle(document.documentElement)
    return Object.fromEntries(tokenNames.map((name) => [name, style.getPropertyValue(name).trim()]))
  }, names)
}

export async function windowBackground(app: ElectronApplication): Promise<string> {
  const color = await app.evaluate(
    ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getBackgroundColor() ?? '',
  )
  return color.toLowerCase()
}

export type Rgba = [number, number, number, number]

export function parseColor(value: string): Rgba {
  const trimmed = value.trim()
  if (!trimmed || trimmed === 'transparent') return [0, 0, 0, 0]
  const hex = /^#([0-9a-f]{6})$/i.exec(trimmed)
  if (hex) {
    const numeric = Number.parseInt(hex[1] ?? '', 16)
    return [(numeric >> 16) & 0xff, (numeric >> 8) & 0xff, numeric & 0xff, 1]
  }
  const match = /rgba?\(([^)]+)\)/i.exec(trimmed)
  if (!match) throw new Error(`无法解析颜色：${value}`)
  const channels = match[1]!.split(/[\s,/]+/).filter(Boolean).map(Number)
  return [channels[0] ?? 0, channels[1] ?? 0, channels[2] ?? 0, channels[3] ?? 1]
}

export function over(foreground: Rgba, background: Rgba): Rgba {
  const alpha = foreground[3] + background[3] * (1 - foreground[3])
  if (alpha === 0) return [0, 0, 0, 0]
  return [
    (foreground[0] * foreground[3] + background[0] * background[3] * (1 - foreground[3])) / alpha,
    (foreground[1] * foreground[3] + background[1] * background[3] * (1 - foreground[3])) / alpha,
    (foreground[2] * foreground[3] + background[2] * background[3] * (1 - foreground[3])) / alpha,
    alpha,
  ]
}

export function luminance(color: Rgba): number {
  const channels = color.slice(0, 3).map((channel) => {
    const normalized = channel / 255
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * (channels[0] ?? 0) + 0.7152 * (channels[1] ?? 0) + 0.0722 * (channels[2] ?? 0)
}

export function contrast(foreground: Rgba, background: Rgba): number {
  const lighter = Math.max(luminance(foreground), luminance(background))
  const darker = Math.min(luminance(foreground), luminance(background))
  return (lighter + 0.05) / (darker + 0.05)
}

/** 支持 #RRGGBB 与 rgb()/rgba() 字符串的对比度计算。 */
export function contrastRatio(foreground: string, background: string): number {
  return contrast(parseColor(foreground), parseColor(background))
}

/** 把半透明前景按 alpha 合成到背景上，返回 rgb() 字符串。 */
export function composite(foreground: string, background: string): string {
  const top = parseColor(foreground)
  const bottom = parseColor(background)
  const mixed = over([top[0], top[1], top[2], top[3]], [bottom[0], bottom[1], bottom[2], 1])
  return `rgb(${Math.round(mixed[0])}, ${Math.round(mixed[1])}, ${Math.round(mixed[2])})`
}

/** 给前景整体乘以额外透明度后与背景合成，再计算实际落到屏幕上的对比度。 */
export function compositeContrast(foreground: string, background: string, opacity = 1): number {
  const top = parseColor(foreground)
  const bottom = parseColor(background)
  const blended = over([top[0], top[1], top[2], top[3] * opacity], bottom)
  return contrast(blended, bottom)
}

export function gradientColors(image: string): Rgba[] {
  return (image.match(/rgba?\([^)]+\)/g) ?? []).map(parseColor)
}

export function expectReadable(foreground: string, background: string, minimum = 4.5): void {
  expect(
    contrast(parseColor(foreground), parseColor(background)),
    `${foreground} on ${background}`,
  ).toBeGreaterThanOrEqual(minimum)
}
