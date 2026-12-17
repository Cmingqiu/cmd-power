import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'

const DARK_PALETTE = {
  background: '#0b0f14',
  foreground: '#d8dce3',
  cursor: '#3fbf9a',
  cursorAccent: '#0b0f14',
  selectionBackground: '#2a3a52',
  black: '#3a4350',
  red: '#e2837a',
  green: '#6fcf9f',
  yellow: '#ddb16e',
  blue: '#7fa6c9',
  magenta: '#b69bc9',
  cyan: '#7fc0da',
  white: '#b9c5d1',
  brightBlack: '#6a7784',
  brightRed: '#f0a39b',
  brightGreen: '#93e2bd',
  brightYellow: '#eccb90',
  brightBlue: '#a3c4e0',
  brightMagenta: '#cfb9df',
  brightCyan: '#a6dbee',
  brightWhite: '#e4ecf2',
} as const

const LIGHT_PALETTE = {
  background: '#f7f8fa',
  foreground: '#1f2328',
  cursor: '#14735f',
  cursorAccent: '#f7f8fa',
  selectionBackground: '#cbdcee',
  black: '#1f2328',
  red: '#a84237',
  green: '#166f50',
  yellow: '#825410',
  blue: '#26587f',
  magenta: '#7a4489',
  cyan: '#17657a',
  white: '#5a6671',
  brightBlack: '#3f4c57',
  brightRed: '#b84f45',
  brightGreen: '#237a59',
  brightYellow: '#93651c',
  brightBlue: '#3a7098',
  brightMagenta: '#93569f',
  brightCyan: '#22788d',
  brightWhite: '#65727d',
} as const

const ACTIVE_LINE_LIGHT = 'rgb(234, 240, 245)'
const SELECTION_LIGHT = 'rgb(203, 220, 238)'
const SEARCH_BACKGROUND = 'rgb(255, 212, 0)'
const SEARCH_FOREGROUND = 'rgb(17, 19, 24)'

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

function activeRows(page: Page) {
  return page.locator('.terminal-layer--active .xterm-rows')
}

function pickPalette(theme: Record<string, string | undefined>, expected: Record<string, string>): Record<string, string | undefined> {
  return Object.fromEntries(Object.keys(expected).map((key) => [key, theme[key]]))
}

function readTerminalTheme(page: Page): Promise<Record<string, string | undefined>> {
  return page.evaluate(() => {
    const term = (window as unknown as { __term?: { options: { theme: Record<string, string | undefined> } } }).__term
    return { ...(term?.options.theme ?? {}) }
  })
}

function readTokens(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const style = getComputedStyle(document.documentElement)
    return Object.fromEntries(
      ['--err', '--ok', '--warn', '--accent', '--bg-window'].map((name) => [name, style.getPropertyValue(name).trim().toLowerCase()]),
    )
  })
}

async function selectTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  const dialog = page.getByRole('dialog', { name: '设置' })
  if ((await dialog.count()) === 0) await page.getByRole('button', { name: '设置' }).click()
  await dialog.getByRole('tab', { name: '外观' }).click()
  await dialog.getByLabel('应用主题').selectOption(theme)
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  await dialog.getByRole('button', { name: '关闭' }).click()
  await expect(dialog).toHaveCount(0)
}

async function sendToLatestPort(page: Page, text: string): Promise<void> {
  await page.evaluate((value) => {
    const ports = (window as unknown as { __termPorts?: MessagePort[] }).__termPorts
    const port = ports?.[ports.length - 1]
    if (!port) throw new Error('还没有可用的终端端口')
    port.postMessage({ t: 'input', data: new TextEncoder().encode(value).buffer })
  }, text)
}

/** 光标行里铺上指定底色的单元格数（DOM renderer 会裁剪行尾无内容单元格，所以只断言 >0）。 */
function cursorRowCells(page: Page, background: string): Promise<number> {
  return page.evaluate((expected) => {
    type Term = { buffer: { active: { cursorY: number; baseY: number; viewportY: number } } }
    const term = (window as unknown as { __term?: Term }).__term
    if (!term) throw new Error('__term 未暴露')
    const active = term.buffer.active
    const row = active.cursorY + active.baseY - active.viewportY
    const rows = document.querySelectorAll('.terminal-layer--active .xterm-rows > div')
    const cells = [...(rows[row]?.querySelectorAll('span') ?? [])]
    return cells.filter((cell) => getComputedStyle(cell).backgroundColor === expected).length
  }, background)
}

type CellStyle = { text: string; background: string; color: string }

function cellsWithBackground(page: Page, background: string): Promise<CellStyle[]> {
  return page.evaluate((expected) => {
    const cells = [...document.querySelectorAll('.terminal-layer--active .xterm-rows span')]
    return cells
      .map((cell) => {
        const style = getComputedStyle(cell)
        return { text: cell.textContent ?? '', background: style.backgroundColor, color: style.color }
      })
      .filter((cell) => cell.background === expected)
  }, background)
}

function selectionOverlayBackgrounds(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('.terminal-layer--active .xterm-selection > div')].map((piece) => getComputedStyle(piece).backgroundColor),
  )
}

function selectCellRange(page: Page): Promise<void> {
  return page.evaluate(() => {
    const term = (window as unknown as { __term?: { select: (column: number, row: number, length: number) => void } }).__term
    if (!term) throw new Error('__term 未暴露')
    term.select(0, 0, 5)
  })
}

function clearTerminalSelection(page: Page): Promise<void> {
  return page.evaluate(() => {
    const term = (window as unknown as { __term?: { clearSelection: () => void } }).__term
    term?.clearSelection()
  })
}

function hasTerminalSelection(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const term = (window as unknown as { __term?: { hasSelection: () => boolean } }).__term
    return term?.hasSelection() ?? false
  })
}

test('浅色终端色板在真实窗口中生效，语义色与界面令牌一致且深色基线不变', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-terminal-light-palette-'))
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

    const dark = await readTerminalTheme(page)
    expect(pickPalette(dark, DARK_PALETTE)).toEqual(DARK_PALETTE)
    expect(dark.selectionForeground).toBeUndefined()
    const darkTokens = await readTokens(page)
    expect(darkTokens).toEqual({
      '--err': '#e2837a',
      '--ok': '#6fcf9f',
      '--warn': '#ddb16e',
      '--accent': '#3fbf9a',
      '--bg-window': '#0b0f14',
    })
    expect(dark.red).toBe(darkTokens['--err'])
    expect(dark.green).toBe(darkTokens['--ok'])
    expect(dark.yellow).toBe(darkTokens['--warn'])
    expect(dark.cursor).toBe(darkTokens['--accent'])
    expect(dark.background).toBe(darkTokens['--bg-window'])

    await selectTheme(page, 'light')
    await expect.poll(async () => (await readTerminalTheme(page)).background, { timeout: 10_000 }).toBe('#f7f8fa')
    const light = await readTerminalTheme(page)
    expect(pickPalette(light, LIGHT_PALETTE)).toEqual(LIGHT_PALETTE)
    expect(light.selectionForeground).toBeUndefined()
    const lightTokens = await readTokens(page)
    expect(lightTokens).toEqual({
      '--err': '#a84237',
      '--ok': '#166f50',
      '--warn': '#825410',
      '--accent': '#14735f',
      '--bg-window': '#f7f8fa',
    })
    expect(light.red).toBe(lightTokens['--err'])
    expect(light.green).toBe(lightTokens['--ok'])
    expect(light.yellow).toBe(lightTokens['--warn'])
    expect(light.cursor).toBe(lightTokens['--accent'])
    expect(light.background).toBe(lightTokens['--bg-window'])

    await selectTheme(page, 'dark')
    await expect.poll(async () => (await readTerminalTheme(page)).background, { timeout: 10_000 }).toBe('#0b0f14')
    expect(pickPalette(await readTerminalTheme(page), DARK_PALETTE)).toEqual(DARK_PALETTE)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('浅色文本选择、当前输入行与搜索高亮按真实渲染生效，搜索只改选区色', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-terminal-light-render-'))
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await selectTheme(page, 'light')
    await expect.poll(async () => (await readTerminalTheme(page)).background, { timeout: 10_000 }).toBe('#f7f8fa')

    await sendToLatestPort(page, 'echo light-search-needle\r')
    await expect(activeRows(page)).toContainText('light-search-needle', { timeout: 15_000 })

    const layer = page.locator('.terminal-layer--active')
    const textarea = layer.locator('.xterm-helper-textarea')
    await textarea.focus()
    await expect(textarea).toBeFocused()
    await expect(layer.locator('.xterm-decoration')).toHaveCount(1)
    await expect.poll(() => cursorRowCells(page, ACTIVE_LINE_LIGHT), { timeout: 10_000 }).toBeGreaterThan(0)

    // 普通文本选择：DOM 覆盖层与单元格都使用调校后的柔和冷蓝，文字仍为默认深色。
    await selectCellRange(page)
    await expect.poll(() => selectionOverlayBackgrounds(page), { timeout: 10_000 }).toContain(SELECTION_LIGHT)
    expect((await selectionOverlayBackgrounds(page)).every((background) => background === SELECTION_LIGHT)).toBe(true)
    await expect.poll(async () => (await cellsWithBackground(page, SELECTION_LIGHT)).length, { timeout: 10_000 }).toBeGreaterThan(0)

    await clearTerminalSelection(page)
    await expect.poll(() => hasTerminalSelection(page), { timeout: 10_000 }).toBe(false)
    await expect.poll(() => selectionOverlayBackgrounds(page), { timeout: 10_000 }).toEqual([])
    // 普通文本选择不改变当前输入行高亮，移除选择后光标行仍是调校后的冷色底纹。
    await expect.poll(() => cursorRowCells(page, ACTIVE_LINE_LIGHT), { timeout: 10_000 }).toBeGreaterThan(0)

    // 搜索期：只把 selectionBackground / selectionForeground 换成黄底深字。
    const beforeSearch = await readTerminalTheme(page)
    expect(beforeSearch.selectionBackground).toBe('#cbdcee')
    await textarea.focus()
    await page.keyboard.press('Control+f')
    const searchInput = page.getByRole('textbox', { name: '搜索缓冲区' })
    await expect(searchInput).toBeVisible()
    expect(await readTerminalTheme(page)).toEqual(beforeSearch)
    await searchInput.fill('light-search-needle')
    await expect.poll(async () => (await readTerminalTheme(page)).selectionBackground, { timeout: 10_000 }).toBe('#ffd400')
    const searching = await readTerminalTheme(page)
    expect(searching).toEqual({
      ...beforeSearch,
      selectionBackground: '#ffd400',
      selectionForeground: '#111318',
    })
    expect(searching.background).toBe('#f7f8fa')
    expect(searching.cursor).toBe('#14735f')
    expect(searching.red).toBe(LIGHT_PALETTE.red)

    // 真实渲染：黄底覆盖在搜索命中上，命中文字压深为 #111318；普通文本选择色不再出现在命中上。
    await expect.poll(async () => (await cellsWithBackground(page, SEARCH_BACKGROUND)).length, { timeout: 10_000 }).toBeGreaterThan(0)
    const searchCells = await cellsWithBackground(page, SEARCH_BACKGROUND)
    // xterm 的 DOM 单元格可能按样式边界拆成多个 span，拼起来才是完整命中文本。
    expect(searchCells.map((cell) => cell.text).join('')).toContain('light-search-needle')
    expect(searchCells.every((cell) => cell.color === SEARCH_FOREGROUND)).toBe(true)
    await expect.poll(() => selectionOverlayBackgrounds(page), { timeout: 10_000 }).toContain(SEARCH_BACKGROUND)
    await expect.poll(async () => (await cellsWithBackground(page, SELECTION_LIGHT)).length, { timeout: 10_000 }).toBe(0)

    await searchInput.fill('')
    await expect.poll(() => readTerminalTheme(page), { timeout: 10_000 }).toEqual(beforeSearch)
    expect(await hasTerminalSelection(page)).toBe(false)
    await expect.poll(async () => (await cellsWithBackground(page, SEARCH_BACKGROUND)).length, { timeout: 10_000 }).toBe(0)
    await textarea.focus()
    await expect.poll(() => cursorRowCells(page, ACTIVE_LINE_LIGHT), { timeout: 10_000 }).toBeGreaterThan(0)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})
