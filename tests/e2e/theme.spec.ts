import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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

type Surfaces = {
  theme: string | null
  colorScheme: string
  body: string
  ctxbar: string
  host: string
  terminal: string
  terminalTheme: string | null
}

async function readSurfaces(page: Page): Promise<Surfaces> {
  return await page.evaluate(() => {
    const background = (selector: string): string => {
      const element = document.querySelector(selector)
      return element ? getComputedStyle(element).backgroundColor : 'missing'
    }
    const term = (
      window as unknown as { __term?: { options: { theme: { background?: string } } } }
    ).__term
    return {
      theme: document.documentElement.dataset.theme ?? null,
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
      body: background('body'),
      ctxbar: background('[data-testid="ctxbar"]'),
      host: background('.terminal-layer--active .terminal-host'),
      terminal: background('.terminal-layer--active .xterm-scrollable-element'),
      terminalTheme: term?.options.theme.background ?? null,
    }
  })
}

const DARK_SURFACES: Surfaces = {
  theme: 'dark',
  colorScheme: 'dark',
  body: 'rgb(11, 15, 20)',
  ctxbar: 'rgb(11, 15, 20)',
  host: 'rgb(11, 15, 20)',
  terminal: 'rgb(11, 15, 20)',
  terminalTheme: '#0b0f14',
}

const LIGHT_SURFACES: Surfaces = {
  theme: 'light',
  colorScheme: 'light',
  body: 'rgb(247, 248, 250)',
  ctxbar: 'rgb(247, 248, 250)',
  host: 'rgb(247, 248, 250)',
  terminal: 'rgb(247, 248, 250)',
  terminalTheme: '#f7f8fa',
}

test('设置中选择「应用主题」浅色后，根主题与终端区域即时切换并可切回深色', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-app-theme-'))
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => readSurfaces(page), { timeout: 10_000 }).toEqual(DARK_SURFACES)

    let settings = await openSettings(page)
    await expect(settings.getByRole('tab', { name: '终端外观' })).toHaveCount(0)
    await expect(settings.getByRole('tab', { name: '外观' })).toBeVisible()
    await settings.getByRole('tab', { name: '外观' }).click()
    await expect(settings.getByLabel('配色主题')).toHaveCount(0)
    const theme = settings.getByLabel('应用主题')
    await expect(theme).toHaveValue('dark')
    await theme.selectOption('light')
    // 设置弹框仍开着时根主题就必须已经切换；无需刷新、无需重开会话。
    await expect.poll(() => readSurfaces(page), { timeout: 10_000 }).toEqual(LIGHT_SURFACES)
    await expect(settings).toBeVisible()
    await settings.getByRole('button', { name: '关闭' }).click()
    await expect(settings).toHaveCount(0)
    await expect(page.locator('[data-status="connected"]')).toBeVisible()

    settings = await openSettings(page)
    await settings.getByRole('tab', { name: '外观' }).click()
    await settings.getByLabel('应用主题').selectOption('dark')
    await expect.poll(() => readSurfaces(page), { timeout: 10_000 }).toEqual(DARK_SURFACES)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

type ButtonStyle = {
  color: string
  backgroundColor: string
  outlineStyle: string
  outlineColor: string
  outlineWidth: string
  focusVisible: boolean
}

async function readButtonStyle(page: Page, testId: string): Promise<ButtonStyle> {
  return await page.getByTestId(testId).evaluate((element) => {
    const style = getComputedStyle(element)
    return {
      color: style.color,
      backgroundColor: style.backgroundColor,
      outlineStyle: style.outlineStyle,
      outlineColor: style.outlineColor,
      outlineWidth: style.outlineWidth,
      focusVisible: element.matches(':focus-visible'),
    }
  })
}

async function pressWithoutClick(page: Page, testId: string, expectedBackground: string): Promise<void> {
  const button = page.getByTestId(testId)
  const box = await button.boundingBox()
  if (!box) throw new Error(`${testId} 没有布局盒`)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  try {
    await expect.poll(async () => (await readButtonStyle(page, testId)).backgroundColor).toBe(expectedBackground)
  } finally {
    // 移开再抬起，避免真的触发窗口操作。
    await page.mouse.move(4, 4)
    await page.mouse.up()
  }
}

async function focusButtonByKeyboard(page: Page, testId: string): Promise<ButtonStyle> {
  const button = page.getByTestId(testId)
  await button.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(button).toBeFocused()
  return await readButtonStyle(page, testId)
}

test('浅色下自绘窗口三键的默认、悬停、按压、焦点与关闭危险态清楚，深色保持原样', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-app-theme-controls-'))
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

    const minimize = page.getByTestId('window-minimize')
    const close = page.getByTestId('window-close')

    // —— 深色基线（改动前实际值）——
    expect(await readButtonStyle(page, 'window-minimize')).toMatchObject({
      color: 'rgb(106, 119, 132)',
      backgroundColor: 'rgba(0, 0, 0, 0)',
    })
    await minimize.hover()
    await expect
      .poll(async () => (await readButtonStyle(page, 'window-minimize')).backgroundColor)
      .toBe('rgba(255, 255, 255, 0.06)')
    await expect
      .poll(async () => (await readButtonStyle(page, 'window-minimize')).color)
      .toBe('rgb(185, 197, 209)')
    await pressWithoutClick(page, 'window-minimize', 'rgba(255, 255, 255, 0.09)')
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isMinimized() ?? null)).toBe(false)

    expect(await focusButtonByKeyboard(page, 'window-minimize')).toMatchObject({
      focusVisible: true,
      outlineStyle: 'solid',
      outlineColor: 'rgb(63, 191, 154)',
    })
    await close.hover()
    await expect.poll(async () => (await readButtonStyle(page, 'window-close')).backgroundColor).toBe('rgb(226, 131, 122)')
    await expect.poll(async () => (await readButtonStyle(page, 'window-close')).color).toBe('rgb(255, 255, 255)')
    await pressWithoutClick(page, 'window-close', 'rgb(201, 111, 104)')

    // —— 切到浅色：三键不使用组件分支，而是同一组语义令牌的结果 ——
    let settings = await openSettings(page)
    await settings.getByRole('tab', { name: '外观' }).click()
    await settings.getByLabel('应用主题').selectOption('light')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await settings.getByRole('button', { name: '关闭' }).click()
    await page.mouse.move(4, 4)

    await expect
      .poll(async () => (await readButtonStyle(page, 'window-minimize')).color)
      .toBe('rgb(91, 110, 106)')
    expect((await readButtonStyle(page, 'window-minimize')).backgroundColor).toBe('rgba(0, 0, 0, 0)')
    await minimize.hover()
    await expect
      .poll(async () => (await readButtonStyle(page, 'window-minimize')).backgroundColor)
      .toBe('rgba(28, 43, 41, 0.08)')
    await expect
      .poll(async () => (await readButtonStyle(page, 'window-minimize')).color)
      .toBe('rgb(53, 71, 68)')
    await pressWithoutClick(page, 'window-minimize', 'rgba(28, 43, 41, 0.1)')
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isMinimized() ?? null)).toBe(false)

    expect(await focusButtonByKeyboard(page, 'window-minimize')).toMatchObject({
      focusVisible: true,
      outlineStyle: 'solid',
      outlineColor: 'rgb(20, 115, 95)',
    })
    expect(await focusButtonByKeyboard(page, 'window-close')).toMatchObject({
      focusVisible: true,
      outlineStyle: 'solid',
      outlineColor: 'rgb(20, 115, 95)',
    })

    await close.hover()
    await expect.poll(async () => (await readButtonStyle(page, 'window-close')).backgroundColor).toBe('rgb(168, 66, 55)')
    await expect.poll(async () => (await readButtonStyle(page, 'window-close')).color).toBe('rgb(255, 255, 255)')
    await pressWithoutClick(page, 'window-close', 'rgb(142, 51, 43)')
    expect(
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed()).length),
    ).toBe(1)

    // 切回深色恢复原基线。
    settings = await openSettings(page)
    await settings.getByRole('tab', { name: '外观' }).click()
    await settings.getByLabel('应用主题').selectOption('dark')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await settings.getByRole('button', { name: '关闭' }).click()
    await page.mouse.move(4, 4)
    await expect
      .poll(async () => (await readButtonStyle(page, 'window-minimize')).color)
      .toBe('rgb(106, 119, 132)')
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('浅色写入原有 theme 字段，重启与新标签继续使用浅色', async () => {
  test.setTimeout(240_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-app-theme-persist-'))
  let app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    const settings = await openSettings(page)
    await settings.getByRole('tab', { name: '外观' }).click()
    await settings.getByLabel('应用主题').selectOption('light')
    await expect.poll(() => readSurfaces(page), { timeout: 10_000 }).toEqual(LIGHT_SURFACES)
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

  app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => readSurfaces(page), { timeout: 10_000 }).toEqual(LIGHT_SURFACES)
    const settings = await openSettings(page)
    await settings.getByRole('tab', { name: '外观' }).click()
    await expect(settings.getByLabel('应用主题')).toHaveValue('light')
    await settings.getByRole('button', { name: '关闭' }).click()

    await page.getByRole('button', { name: '新建会话' }).click()
    await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: '本地终端' }).click()
    await expect(page.getByRole('tab')).toHaveCount(2)
    await expect.poll(() => readSurfaces(page), { timeout: 20_000 }).toEqual(LIGHT_SURFACES)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('settings.theme 缺失或非法时回落深色', async () => {
  test.setTimeout(240_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-app-theme-fallback-'))
  try {
    for (const payload of [{ schemaVersion: 1, theme: 'sepia' }, { schemaVersion: 1, fontSize: 15 }]) {
      await writeFile(join(userData, 'settings.json'), JSON.stringify(payload), 'utf8')
      const app = await launch(userData)
      try {
        const page = await app.firstWindow()
        await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
        await expect.poll(() => readSurfaces(page), { timeout: 10_000 }).toEqual(DARK_SURFACES)
        const settings = await openSettings(page)
        await settings.getByRole('tab', { name: '外观' }).click()
        await expect(settings.getByLabel('应用主题')).toHaveValue('dark')
        await settings.getByRole('button', { name: '关闭' }).click()
      } finally {
        await app.close()
      }
    }
  } finally {
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

const REQUIRED_TOKENS = [
  '--bg-window',
  '--bg-rail',
  '--bg-files',
  '--bg-status',
  '--bg-raised',
  '--bg-field',
  '--bg-inset',
  '--bg-raised-gradient',
  '--ink',
  '--ink-2',
  '--ink-3',
  '--ink-4',
  '--ink-5',
  '--ink-aux',
  '--on-accent',
  '--on-danger',
  '--accent',
  '--accent-d',
  '--accent-l',
  '--accent-wash',
  '--accent-wash-strong',
  '--accent-border',
  '--accent-fill',
  '--accent-fill-hover',
  '--accent-fill-border',
  '--ok',
  '--warn',
  '--err',
  '--info',
  '--ok-wash',
  '--warn-wash',
  '--err-wash',
  '--info-wash',
  '--ok-border',
  '--warn-border',
  '--err-border',
  '--info-border',
  '--line',
  '--line-strong',
  '--control-border',
  '--control-border-hover',
  '--glass-border',
  '--overlay-hover-soft',
  '--overlay-hover',
  '--overlay-hover-strong',
  '--overlay-pressed',
  '--overlay-disabled',
  '--hint-ghost-opacity',
  '--splitter-active-opacity',
  '--rail-resize-active-opacity',
  '--selected-border',
  '--selected-ink',
  '--selected-indicator',
  '--focus-ring',
  '--focus-glow',
  '--scrollbar-thumb',
  '--scrollbar-thumb-hover',
  '--scrim',
  '--highlight-inset',
  '--shadow-inset-key',
  '--shadow-float',
] as const

const LEGACY_TOKENS = ['--bg', '--bg-side', '--bg-center', '--bg-dialog', '--border', '--text', '--text-dim', '--danger'] as const

async function readTokens(page: Page, names: readonly string[]): Promise<Record<string, string>> {
  return await page.evaluate((tokenNames) => {
    const style = getComputedStyle(document.documentElement)
    return Object.fromEntries(tokenNames.map((name) => [name, style.getPropertyValue(name).trim()]))
  }, names)
}

function luminanceOf(hex: string): number {
  const value = /^#([0-9a-f]{6})$/i.exec(hex.trim())
  if (!value) throw new Error(`不是 #RRGGBB 颜色：${hex}`)
  const numeric = Number.parseInt(value[1] ?? '', 16)
  const channels = [(numeric >> 16) & 0xff, (numeric >> 8) & 0xff, numeric & 0xff].map((channel) => {
    const normalized = channel / 255
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * (channels[0] ?? 0) + 0.7152 * (channels[1] ?? 0) + 0.0722 * (channels[2] ?? 0)
}

function tokenContrast(foreground: string, background: string): number {
  const lighter = Math.max(luminanceOf(foreground), luminanceOf(background))
  const darker = Math.min(luminanceOf(foreground), luminanceOf(background))
  return (lighter + 0.05) / (darker + 0.05)
}

test('深浅语义令牌成对完整，浅色正文、控件边界与状态色满足对比度，旧调色板已收口', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-app-theme-tokens-'))
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

    const dark = await readTokens(page, [...REQUIRED_TOKENS, ...LEGACY_TOKENS])
    for (const name of REQUIRED_TOKENS) expect(dark[name], `深色缺少 ${name}`).not.toBe('')
    for (const name of LEGACY_TOKENS) expect(dark[name], `旧调色板 ${name} 仍生效`).toBe('')
    expect(dark['--bg-window']?.toLowerCase()).toBe('#0b0f14')
    expect(dark['--bg-rail']?.toLowerCase()).toBe('rgba(18, 23, 29, 0.6)')
    expect(dark['--ink']?.toLowerCase()).toBe('#e4ecf2')
    expect(dark['--accent']?.toLowerCase()).toBe('#3fbf9a')
    expect(dark['--control-border']?.toLowerCase()).toBe('#24282f')
    expect(dark['--ink-aux']?.toLowerCase()).toBe('#6a7784')
    expect(dark['--hint-ghost-opacity']).toBe('0.85')
    expect(dark['--splitter-active-opacity']).toBe('0.5')
    expect(dark['--rail-resize-active-opacity']).toBe('0.6')

    const settings = await openSettings(page)
    await settings.getByRole('tab', { name: '外观' }).click()
    await settings.getByLabel('应用主题').selectOption('light')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

    const light = await readTokens(page, REQUIRED_TOKENS)
    for (const name of REQUIRED_TOKENS) expect(light[name], `浅色缺少 ${name}`).not.toBe('')
    expect(light['--bg-window']?.toLowerCase()).toBe('#f7f8fa')
    expect(light['--bg-rail']?.toLowerCase()).toBe('#edf2f1')
    expect(light['--bg-files']?.toLowerCase()).toBe('#f1f5f3')
    expect(light['--bg-status']?.toLowerCase()).toBe('#ebf0ee')
    expect(light['--bg-raised']?.toLowerCase()).toBe('#fcfdfc')
    expect(light['--ink']?.toLowerCase()).toBe('#1c2b29')
    expect(light['--ink-2']?.toLowerCase()).toBe('#354744')
    expect(light['--ink-3']?.toLowerCase()).toBe('#4d605d')
    expect(light['--ink-4']?.toLowerCase()).toBe('#5b6e6a')
    expect(light['--ink-5']?.toLowerCase()).toBe('#71817d')
    expect(light['--ink-aux']?.toLowerCase()).toBe('#4d605d')
    expect(light['--hint-ghost-opacity']).toBe('1')
    expect(light['--splitter-active-opacity']).toBe('1')
    expect(light['--rail-resize-active-opacity']).toBe('1')
    expect(light['--accent']?.toLowerCase()).toBe('#14735f')
    expect(light['--accent-d']?.toLowerCase()).toBe('#0f5d4d')
    expect(light['--accent-l']?.toLowerCase()).toBe('#0e6554')
    expect(light['--ok']?.toLowerCase()).toBe('#166f50')
    expect(light['--warn']?.toLowerCase()).toBe('#825410')
    expect(light['--err']?.toLowerCase()).toBe('#a84237')
    expect(light['--info']?.toLowerCase()).toBe('#2b6580')
    expect(light['--line']?.toLowerCase()).toBe('#d7e1de')
    expect(light['--line-strong']?.toLowerCase()).toBe('#c3d0cc')
    expect(light['--control-border']?.toLowerCase()).toBe('#788c88')
    expect(light['--scrim']?.toLowerCase()).toContain('rgba(28, 43, 41')
    expect(light['--shadow-float']?.toLowerCase()).toContain('rgba(28, 43, 41')
    expect(light['--shadow-float']?.toLowerCase()).not.toContain('0.85')

    const surfaces = ['--bg-window', '--bg-rail', '--bg-files', '--bg-status', '--bg-raised'] as const
    for (const ink of ['--ink', '--ink-2', '--ink-3', '--ink-4', '--ink-aux'] as const) {
      for (const surface of surfaces) {
        expect(
          tokenContrast(light[ink] ?? '', light[surface] ?? ''),
          `${ink} 在 ${surface} 上`,
        ).toBeGreaterThanOrEqual(4.5)
      }
    }
    for (const boundary of ['--control-border', '--accent'] as const) {
      for (const surface of ['--bg-window', '--bg-rail', '--bg-files', '--bg-status'] as const) {
        expect(
          tokenContrast(light[boundary] ?? '', light[surface] ?? ''),
          `${boundary} 在 ${surface} 上`,
        ).toBeGreaterThanOrEqual(3)
      }
    }
    for (const status of ['--ok', '--warn', '--err', '--info'] as const) {
      expect(tokenContrast(light[status] ?? '', light['--bg-status'] ?? ''), `${status} 在状态栏上`).toBeGreaterThanOrEqual(4.5)
    }
    expect(tokenContrast(light['--on-accent'] ?? '', light['--accent'] ?? '')).toBeGreaterThanOrEqual(4.5)
    expect(tokenContrast(light['--on-danger'] ?? '', light['--err'] ?? '')).toBeGreaterThanOrEqual(4.5)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})
