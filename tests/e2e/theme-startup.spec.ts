import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { launchThemeApp, openSettings, selectTheme, windowBackground } from '../helpers/theme-harness'

const DARK_WINDOW_BACKGROUND = '#0b0f14'
const LIGHT_WINDOW_BACKGROUND = '#f7f8fa'
const PROBE_FRAME_COUNT = 5

/**
 * 在页面任何业务脚本之前安装观察器：记录 data-theme 首次出现/变化的顺序、
 * 第一个动画帧时的主题，以及 CSP 违规。只在重载时注入，用来验证首帧顺序。
 */
const THEME_PROBE = `(() => {
  const probe = {
    seen: [],
    firstFrameTheme: 'unset',
    domContentLoadedTheme: 'unset',
    loadTheme: 'unset',
    framesObserved: 0,
    cspViolations: [],
    errors: [],
  }
  window.__themeStartupProbe = probe
  const read = () => (document.documentElement ? document.documentElement.getAttribute('data-theme') : null)
  const record = () => {
    const value = read()
    if (value !== probe.seen[probe.seen.length - 1]) probe.seen.push(value)
  }
  new MutationObserver(record).observe(document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-theme'],
  })
  document.addEventListener('securitypolicyviolation', (event) => {
    probe.cspViolations.push(event.violatedDirective + ' ' + event.blockedURI)
  })
  window.addEventListener('error', (event) => probe.errors.push(String(event.message)))
  document.addEventListener('DOMContentLoaded', () => {
    record()
    probe.domContentLoadedTheme = read()
  })
  window.addEventListener('load', () => {
    record()
    probe.loadTheme = read()
  })
  let frames = 0
  const frame = () => {
    record()
    if (probe.firstFrameTheme === 'unset') probe.firstFrameTheme = read()
    probe.framesObserved = ++frames
    if (frames < ${PROBE_FRAME_COUNT}) requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
})()`

type ThemeProbe = {
  seen: Array<string | null>
  firstFrameTheme: string | null | 'unset'
  domContentLoadedTheme: string | null | 'unset'
  loadTheme: string | null | 'unset'
  framesObserved: number
  cspViolations: string[]
  errors: string[]
}

async function readThemeProbe(page: Page): Promise<ThemeProbe> {
  const probe = await page.evaluate(
    () => (window as unknown as { __themeStartupProbe?: ThemeProbe }).__themeStartupProbe,
  )
  if (!probe) throw new Error('首帧主题探针尚未安装')
  return probe
}

function watchCsp(page: Page): string[] {
  const issues: string[] = []
  page.on('console', (message) => {
    const text = message.text()
    if (
      message.type() === 'error' &&
      /Content Security Policy|Refused to|violates the following/i.test(text)
    ) {
      issues.push(text)
    }
  })
  page.on('pageerror', (error) => issues.push(`pageerror: ${error.message}`))
  return issues
}

/** 重载后读取首帧探针；重载仍走生产构建出的同一份 HTML 与主进程 CSP 响应头。 */
async function reloadAndProbe(page: Page, expectedTheme: 'dark' | 'light'): Promise<ThemeProbe> {
  await page.addInitScript({ content: THEME_PROBE })
  await page.reload()
  await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
  // connected 状态可能早于首个 rAF；等探针跑完整个观察窗口，避免把尚未采样误判为首帧无主题。
  await expect
    .poll(async () => (await readThemeProbe(page)).framesObserved, { timeout: 10_000 })
    .toBe(PROBE_FRAME_COUNT)
  const probe = await readThemeProbe(page)
  expect(probe.firstFrameTheme).toBe(expectedTheme)
  expect(probe.domContentLoadedTheme).toBe(expectedTheme)
  expect(probe.loadTheme).toBe(expectedTheme)
  expect(probe.seen.filter((value) => value !== null)).toEqual([expectedTheme])
  expect(probe.cspViolations).toEqual([])
  expect(probe.errors).toEqual([])
  return probe
}

test('默认深色启动，运行中切换浅色/深色同步更新根主题与窗口底色', async () => {
  test.setTimeout(240_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-theme-startup-toggle-'))
  const app = await launchThemeApp(userData)
  try {
    const page = await app.firstWindow()
    const cspIssues = watchCsp(page)
    expect(await windowBackground(app)).toBe(DARK_WINDOW_BACKGROUND)
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await reloadAndProbe(page, 'dark')

    await selectTheme(page, 'light', { close: true })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect.poll(() => windowBackground(app), { timeout: 10_000 }).toBe(LIGHT_WINDOW_BACKGROUND)
    await expect.poll(
      () => page.evaluate(() => getComputedStyle(document.body).backgroundColor),
      { timeout: 10_000 },
    ).toBe('rgb(247, 248, 250)')
    await reloadAndProbe(page, 'light')
    expect(await windowBackground(app)).toBe(LIGHT_WINDOW_BACKGROUND)

    await selectTheme(page, 'dark', { close: true })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect.poll(() => windowBackground(app), { timeout: 10_000 }).toBe(DARK_WINDOW_BACKGROUND)
    await expect.poll(
      () => page.evaluate(() => getComputedStyle(document.body).backgroundColor),
      { timeout: 10_000 },
    ).toBe('rgb(11, 15, 20)')
    await reloadAndProbe(page, 'dark')

    expect(cspIssues).toEqual([])
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('已保存浅色重启后首帧即浅色，窗口初始底色一致且无 CSP 报错', async () => {
  test.setTimeout(240_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-theme-startup-light-'))
  let app = await launchThemeApp(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await selectTheme(page, 'light', { close: true })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect.poll(() => windowBackground(app), { timeout: 10_000 }).toBe(LIGHT_WINDOW_BACKGROUND)
    await expect
      .poll(
        async () => {
          try {
            return (JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8')) as { theme?: string }).theme
          } catch {
            return undefined
          }
        },
        { timeout: 10_000 },
      )
      .toBe('light')
  } finally {
    await app.close()
  }

  app = await launchThemeApp(userData)
  try {
    const page = await app.firstWindow()
    const cspIssues = watchCsp(page)
    expect(await windowBackground(app)).toBe(LIGHT_WINDOW_BACKGROUND)
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
      'rgb(247, 248, 250)',
    )
    await reloadAndProbe(page, 'light')
    const dialog = await openSettings(page)
    await dialog.getByRole('tab', { name: '外观' }).click()
    await expect(dialog.getByLabel('应用主题')).toHaveAttribute('data-value', 'light')
    await dialog.getByRole('button', { name: '关闭' }).click()
    expect(cspIssues).toEqual([])

    const saved = JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8')) as Record<string, unknown>
    expect(saved.theme).toBe('light')
    expect(Object.keys(saved).sort()).toEqual(
      expect.arrayContaining(['schemaVersion', 'theme']),
    )
    expect(saved).not.toHaveProperty('followSystem')
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('已保存深色重启后首帧与窗口底色保持默认深色', async () => {
  test.setTimeout(240_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-theme-startup-dark-'))
  try {
    await writeFile(join(userData, 'settings.json'), JSON.stringify({ schemaVersion: 1, theme: 'dark' }), 'utf8')
    const app = await launchThemeApp(userData)
    try {
      const page = await app.firstWindow()
      const cspIssues = watchCsp(page)
      expect(await windowBackground(app)).toBe(DARK_WINDOW_BACKGROUND)
      await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
        'rgb(11, 15, 20)',
      )
      await reloadAndProbe(page, 'dark')
      expect(cspIssues).toEqual([])
    } finally {
      await app.close()
    }
  } finally {
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})
