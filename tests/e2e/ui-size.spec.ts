import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'

const run = promisify(execFile)

type TierIndex = 0 | 1 | 2
type SizeSnapshot = {
  uiSize: string | null
  icons: Record<string, number[]>
  fonts: Record<string, number>
  heights: Record<string, number>
  terminalFontSize: number | null
}

const ICON_TIERS: Record<string, [number, number, number]> = {
  window: [13, 16, 18],
  dialogClose: [13, 16, 18],
  railNew: [15, 18, 21],
  railFoot: [15, 18, 21],
  chevron: [12, 14, 16],
  tabClose: [10, 12, 14],
  branch: [11, 13, 15],
  metric: [12.5, 15, 18],
  filesOp: [15, 18, 21],
  filesStatus: [15, 18, 21],
  search: [14, 16, 18],
  caret: [11, 13, 15],
  fileType: [14, 16, 18],
}

const STRIP_TIERS: readonly [number, number, number] = [16, 20, 24]

const FONT_TIERS: Record<string, [number, number, number]> = {
  tabName: [12.5, 14.5, 16],
  ctxName: [13, 15, 17],
  metric: [11, 12.5, 14.5],
  filesTitle: [12.5, 14.5, 16],
  fileRow: [12.5, 14.5, 16],
  dialogTitle: [16, 18.5, 21],
  dialogBody: [13, 15, 17],
  settingsHeading: [14, 16, 18],
  settingsNav: [13, 15, 17],
  headerAction: [12, 14, 15.5],
  settingsLabel: [12, 14, 15.5],
  fileStatusbar: [11, 12.5, 14.5],
  sliderValue: [12, 14, 15.5],
}

const HEIGHT_TIERS = {
  tab: [29, 33, 38],
  groupHead: [28, 32, 36],
  branch: [21, 24, 27],
  statusbar: [28, 32, 36],
  filesStatusbar: [30, 35, 39],
  filesSearch: [34, 39, 44],
  filesSearchInput: [22, 25, 29],
  fileRow: [24, 28, 31],
  dialogHeader: [56, 64, 73],
  settingsNavItem: [36, 41, 47],
} as const

async function prepareHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'cmdpower-ui-size-home-'))
  await mkdir(join(home, 'docs'), { recursive: true })
  await writeFile(join(home, 'readme.md'), '# ui size\n', 'utf8')
  await writeFile(join(home, 'docs', 'guide.md'), '# guide\n', 'utf8')
  const git = (args: string[]) =>
    run('git', ['-c', 'user.name=cmdpower', '-c', 'user.email=cmdpower@test', ...args], { cwd: home })
  await git(['init', '-b', 'main'])
  await git(['add', '.'])
  await git(['commit', '-m', 'init'])
  return home
}

async function launch(home: string, userData: string): Promise<ElectronApplication> {
  return await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      USERPROFILE: home,
      HOME: home,
    },
  })
}

function activePanel(page: Page) {
  return page.locator('[data-testid="files-pane"][aria-hidden="false"]')
}

async function readSizes(page: Page): Promise<SizeSnapshot> {
  return await page.evaluate(() => {
    const round = (value: number): number => Math.round(value * 100) / 100
    const widths = (selector: string): number[] =>
      Array.from(document.querySelectorAll(selector)).map((element) => round(element.getBoundingClientRect().width))
    const font = (selector: string): number => {
      const element = document.querySelector(selector)
      return element ? round(parseFloat(getComputedStyle(element).fontSize)) : -1
    }
    const height = (selector: string): number => {
      const element = document.querySelector(selector)
      return element ? round(element.getBoundingClientRect().height) : -1
    }
    const activePanel = '[data-testid="files-pane"][aria-hidden="false"]'
    const term = (window as unknown as { __term?: { options?: { fontSize?: number } } }).__term
    return {
      uiSize: document.documentElement.dataset.uiSize ?? null,
      icons: {
        window: widths('.wincontrols .wincontrols__btn svg'),
        dialogClose: widths('.dialog__close svg'),
        railNew: widths('.rail__new svg'),
        railFoot: widths('.rail__foot-btn svg'),
        chevron: widths('.group__head .chev'),
        tabClose: widths('.tab__close svg'),
        branch: widths('.ctxbar__branch svg'),
        metric: widths('.metric__icon'),
        filesOp: widths(`${activePanel} .files__op svg`),
        filesStatus: widths(`${activePanel} .files__status-btn svg`),
        search: widths(`${activePanel} .files__search-icon svg`),
        caret: widths(`${activePanel} .file-row__caret svg`).slice(0, 1),
        fileType: widths(`${activePanel} .file-row__icon svg`).slice(0, 1),
        strip: widths('.files-strip__expand svg'),
      },
      fonts: {
        tabName: font('.tab__name'),
        ctxName: font('.ctxbar__name'),
        metric: font('.metric'),
        filesTitle: font(`${activePanel} .files__title`),
        fileRow: font(`${activePanel} .file-row`),
        dialogTitle: font('.dialog__header h2'),
        dialogBody: font('.dialog__body'),
        settingsHeading: font('.settings-section h3'),
        settingsNav: font('.settings-nav__item'),
        headerAction: font('.dialog__header-actions button'),
        settingsLabel: font('.settings-grid label'),
        fileStatusbar: font(`${activePanel} .files__statusbar`),
        sliderValue: font('.ui-size__value'),
      },
      heights: {
        tab: height('.tab'),
        groupHead: height('.group__head'),
        branch: height('.ctxbar__branch'),
        statusbar: height('.statusbar'),
        filesStatusbar: height(`${activePanel} .files__statusbar`),
        filesSearch: height(`${activePanel} .files__search`),
        filesSearchInput: height(`${activePanel} .files__search-input`),
        fileRow: height(`${activePanel} .file-row`),
        dialogHeader: height('.dialog__header'),
        settingsNavItem: height('.settings-nav .settings-nav__item'),
      },
      terminalFontSize: typeof term?.options?.fontSize === 'number' ? term.options.fontSize : null,
    }
  })
}

function expectClose(actual: number, expected: number, label: string): void {
  expect(Math.abs(actual - expected), `${label}: 期望 ${expected}，实际 ${actual}`).toBeLessThanOrEqual(0.15)
}

async function expectMatchesTable(page: Page, tier: TierIndex): Promise<void> {
  const snapshot = await readSizes(page)
  for (const [key, values] of Object.entries(ICON_TIERS)) {
    const actual = snapshot.icons[key] ?? []
    expect(actual.length, `图标 ${key} 应至少渲染一个`).toBeGreaterThan(0)
    for (const value of actual) expectClose(value, values[tier], `图标 ${key}`)
  }
  for (const [key, values] of Object.entries(FONT_TIERS)) {
    expectClose(snapshot.fonts[key] ?? -1, values[tier], `字号 ${key}`)
  }
  for (const [key, values] of Object.entries(HEIGHT_TIERS)) {
    expectClose(snapshot.heights[key] ?? -1, values[tier], `高度 ${key}`)
  }
  expect(snapshot.terminalFontSize, '终端字符字号必须保持独立').toBe(13)
}

async function readStripWidth(page: Page): Promise<number> {
  const collapse = page.getByTestId('files-status-collapse')
  await collapse.evaluate((element: HTMLElement) => element.click())
  const strip = page.getByTestId('files-strip')
  await expect(strip).toBeVisible()
  const width = await strip.locator('svg').evaluate((element) => Math.round(element.getBoundingClientRect().width * 100) / 100)
  await strip.getByTestId('files-expand').evaluate((element: HTMLElement) => element.click())
  return width
}

test('终端外观的尺寸大小滑块驱动三档界面缩放并持久化', async () => {
  test.setTimeout(240_000)
  const home = await prepareHome()
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-ui-size-data-'))
  let app: ElectronApplication | undefined
  try {
    app = await launch(home, userData)
    let page = await app.firstWindow()
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('ctxbar-branch')).toBeVisible({ timeout: 20_000 })
    const panel = activePanel(page)
    await expect(panel.getByTestId(`tree-row-${join(home, 'docs')}`)).toBeVisible({ timeout: 20_000 })
    await expect(panel.locator('.file-row__caret svg').first()).toBeVisible()
    await page.getByTestId('files-search').click()
    await expect(panel.locator('.files__search-icon svg')).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-ui-size', 'small')

    await page.getByRole('button', { name: '设置' }).click()
    const dialog = page.getByRole('dialog', { name: '设置' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('tab', { name: '终端外观' }).click()
    const slider = dialog.getByRole('slider', { name: '尺寸大小' })
    await expect(slider).toBeVisible()
    const value = dialog.getByTestId('ui-size-value')
    await expect(slider).toHaveValue('0')
    await expect(slider).toHaveAttribute('aria-valuetext', '小')
    await expect(value).toHaveText('小')
    await expect(dialog.locator('.ui-size__scale')).toHaveText('小中大')

    // 它排在「配色主题」之后、「回滚行数上限」之前，且占满设置网格的一整行。
    const order = await dialog.locator('.settings-grid > *').evaluateAll((elements) =>
      elements.map((element) => (element.textContent ?? '').replace(/\s+/g, '')),
    )
    const themeAt = order.findIndex((text) => text.startsWith('配色主题'))
    const sizeAt = order.findIndex((text) => text.startsWith('尺寸大小'))
    const scrollbackAt = order.findIndex((text) => text.startsWith('回滚行数上限'))
    expect(themeAt).toBeGreaterThanOrEqual(0)
    expect(sizeAt).toBe(themeAt + 1)
    expect(scrollbackAt).toBe(sizeAt + 1)

    const small = await readSizes(page)
    expect(small.icons.window).toHaveLength(3)
    expect(small.icons.railFoot).toHaveLength(3)
    expect(small.icons.metric).toHaveLength(3)
    expect(small.icons.filesOp).toHaveLength(5)
    await expectMatchesTable(page, 0)
    expectClose(await readStripWidth(page), STRIP_TIERS[0], '折叠条展开图标（小）')

    // 键盘调档：右方向键到中档，立即热生效。
    await slider.focus()
    await page.keyboard.press('ArrowRight')
    await expect(slider).toHaveValue('1')
    await expect(slider).toHaveAttribute('aria-valuetext', '中')
    await expect(value).toHaveText('中')
    await expect(page.locator('html')).toHaveAttribute('data-ui-size', 'medium')
    await expect
      .poll(async () => (JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8')) as { uiSize?: string }).uiSize)
      .toBe('medium')
    await expectMatchesTable(page, 1)
    expectClose(await readStripWidth(page), STRIP_TIERS[1], '折叠条展开图标（中）')

    // 触到最大值即大档；越界由 range 自己夹住。
    await slider.focus()
    await page.keyboard.press('End')
    await expect(slider).toHaveValue('2')
    await expect(slider).toHaveAttribute('aria-valuetext', '大')
    await expect(value).toHaveText('大')
    await expect(page.locator('html')).toHaveAttribute('data-ui-size', 'large')
    await expectMatchesTable(page, 2)
    expectClose(await readStripWidth(page), STRIP_TIERS[2], '折叠条展开图标（大）')

    await dialog.getByRole('button', { name: '关闭' }).click()
    await expect(dialog).toBeHidden()
    await app.close()
    app = undefined

    // 重启后仍是大档；打开设置时滑块也回到大档。
    app = await launch(home, userData)
    page = await app.firstWindow()
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('html')).toHaveAttribute('data-ui-size', 'large')
    await page.getByRole('button', { name: '设置' }).click()
    const reopened = page.getByRole('dialog', { name: '设置' })
    await reopened.getByRole('tab', { name: '终端外观' }).click()
    const reopenedSlider = reopened.getByRole('slider', { name: '尺寸大小' })
    await expect(reopenedSlider).toHaveValue('2')
    await expect(reopenedSlider).toHaveAttribute('aria-valuetext', '大')
    await expect(reopened.getByTestId('ui-size-value')).toHaveText('大')
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
})
