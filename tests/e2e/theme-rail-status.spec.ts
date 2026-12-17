import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { startTestSshServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'

async function launch(userData: string, extraEnv: Record<string, string> = {}): Promise<ElectronApplication> {
  return await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      USERPROFILE: userData,
      HOME: userData,
      ...extraEnv,
    },
  })
}

async function openSettings(page: Page) {
  await page.getByRole('button', { name: '设置' }).click()
  const dialog = page.getByRole('dialog', { name: '设置' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function selectTheme(page: Page, theme: 'dark' | 'light') {
  const settings = await openSettings(page)
  await settings.getByRole('tab', { name: '外观' }).click()
  await settings.getByLabel('应用主题').selectOption(theme)
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  return settings
}

async function createLocalSession(page: Page): Promise<void> {
  await page.getByTestId('rail-new').click()
  const dialog = page.getByRole('dialog', { name: '主机管理' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '本地终端' }).click()
  await expect(dialog).toBeHidden()
}

function styleOf(locator: Locator, properties: readonly string[], pseudo?: string): Promise<Record<string, string>> {
  return locator.evaluate(
    (element, args) => {
      const style = getComputedStyle(element, args.pseudo ?? null)
      return Object.fromEntries(args.properties.map((name) => [name, style.getPropertyValue(name)]))
    },
    { properties, pseudo },
  )
}

async function styleValue(locator: Locator, property: string, pseudo?: string): Promise<string> {
  return (await styleOf(locator, [property], pseudo))[property] ?? ''
}

async function focusByKeyboard(page: Page, locator: Locator): Promise<void> {
  await locator.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(locator).toBeFocused()
}

function rgbOf(color: string): [number, number, number] {
  const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(color.trim())
  if (!match) throw new Error(`不是 rgb 颜色：${color}`)
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function luminanceOf(color: string): number {
  const [r, g, b] = rgbOf(color).map((channel) => {
    const normalized = channel / 255
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0)
}

function contrastRatio(foreground: string, background: string): number {
  const lighter = Math.max(luminanceOf(foreground), luminanceOf(background))
  const darker = Math.min(luminanceOf(foreground), luminanceOf(background))
  return (lighter + 0.05) / (darker + 0.05)
}

/** 强调线带透明度时先与背后的表面合成，再算实际落到屏幕上的对比度。 */
function compositeRatio(foreground: string, background: string, opacity: number): number {
  const top = rgbOf(foreground)
  const bottom = rgbOf(background)
  const mixed = top.map((channel, index) => Math.round(channel * opacity + (bottom[index] ?? 0) * (1 - opacity)))
  return contrastRatio(`rgb(${mixed[0]}, ${mixed[1]}, ${mixed[2]})`, background)
}

async function readRailState(page: Page) {
  return await page.evaluate(() => {
    const pick = (selector: string, properties: string[], pseudo?: string) => {
      const element = document.querySelector(selector)
      if (!element) throw new Error(`缺少 ${selector}`)
      const style = getComputedStyle(element, pseudo ?? null)
      return Object.fromEntries(properties.map((name) => [name, style.getPropertyValue(name)]))
    }
    return {
      theme: document.documentElement.dataset.theme ?? null,
      column: pick('.rail-column', ['background-color', 'border-right-color']),
      foot: pick('.rail__foot', ['border-top-color']),
      groupHead: pick('.group__head', ['color', 'background-color']),
      groupName: pick('.group__name', ['color']),
      groupCount: pick('.group__count', ['color']),
      chev: pick('.chev', ['color']),
      inactiveTab: pick('.tab:not(.is-active)', ['color', 'background-color']),
      activeTab: pick('.tab.is-active', ['color', 'background-color', 'background-image', 'box-shadow']),
      activeName: pick('.tab.is-active .tab__name', ['color', 'font-weight']),
      activeIndicator: pick('.tab.is-active', ['background-image', 'width'], '::before'),
      newButton: pick('[data-testid="rail-new"]', ['color', 'background-color', 'box-shadow']),
      footButton: pick('[data-testid="rail-settings"]', ['color', 'background-color']),
    }
  })
}

const LIGHT_RAIL_STATE = {
  theme: 'light',
  column: {
    'background-color': 'rgb(237, 242, 241)',
    'border-right-color': 'rgb(215, 225, 222)',
  },
  foot: { 'border-top-color': 'rgb(215, 225, 222)' },
  groupHead: { color: 'rgb(91, 110, 106)', 'background-color': 'rgba(0, 0, 0, 0)' },
  groupName: { color: 'rgb(77, 96, 93)' },
  groupCount: { color: 'rgb(91, 110, 106)' },
  chev: { color: 'rgb(113, 129, 125)' },
  inactiveTab: { color: 'rgb(77, 96, 93)', 'background-color': 'rgba(0, 0, 0, 0)' },
  activeTab: {
    color: 'rgb(14, 101, 84)',
    'background-color': 'rgba(0, 0, 0, 0)',
    'background-image':
      'linear-gradient(90deg, rgba(20, 115, 95, 0.16), rgba(20, 115, 95, 0.07) 58%, rgba(20, 115, 95, 0.02))',
    'box-shadow': 'rgba(20, 115, 95, 0.32) 0px 0px 0px 1px inset',
  },
  activeName: { color: 'rgb(14, 101, 84)', 'font-weight': '500' },
  activeIndicator: {
    'background-image': 'linear-gradient(rgb(26, 129, 107), rgb(15, 93, 77))',
    width: '2px',
  },
  newButton: {
    color: 'rgb(77, 96, 93)',
    'background-color': 'rgba(28, 43, 41, 0.06)',
    'box-shadow': 'rgb(195, 208, 204) 0px 0px 0px 1px inset',
  },
  footButton: { color: 'rgb(91, 110, 106)', 'background-color': 'rgba(0, 0, 0, 0)' },
}

test('浅色会话栏：雾青表面、分组与会话行、选中与悬停即时跟随，切回深色恢复基线', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-theme-rail-'))
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await createLocalSession(page)
    await expect(page.getByRole('tab')).toHaveCount(2)
    await page.mouse.move(640, 300)
    // 新建会话后非当前行的颜色有 0.15s 过渡，等它落到深色基线再取快照。
    await expect
      .poll(async () => (await readRailState(page)).inactiveTab.color, { timeout: 5_000 })
      .toBe('rgb(139, 151, 165)')

    // —— 深色基线：切换前读到的值，切回后必须逐项还原 ——
    const dark = await readRailState(page)
    expect(dark.theme).toBe('dark')
    expect(dark.column).toEqual({
      'background-color': 'rgba(18, 23, 29, 0.6)',
      'border-right-color': 'rgba(255, 255, 255, 0.055)',
    })
    expect(dark.activeTab.color).toBe('rgb(234, 250, 244)')
    expect(dark.activeTab['background-image']).toContain('rgba(63, 191, 154')
    expect(dark.activeIndicator['background-image']).toContain('rgb(139, 233, 207)')
    expect(dark.newButton.color).toBe('rgb(139, 151, 165)')
    expect(dark.footButton.color).toBe('rgb(106, 119, 132)')
    expect(dark.groupCount.color).toBe('rgb(106, 119, 132)')

    // —— 设置弹框仍开着时，根主题与整条会话栏已经切换 ——
    const settings = await selectTheme(page, 'light')
    await expect.poll(() => readRailState(page), { timeout: 10_000 }).toEqual(LIGHT_RAIL_STATE)
    await expect(settings).toBeVisible()
    await settings.getByRole('button', { name: '关闭' }).click()
    await expect(settings).toHaveCount(0)

    // —— 悬停：分组头、非当前会话行、新建按钮、底部工具都换成低透明墨色叠层 ——
    const groupHead = page.locator('.group__head').first()
    await groupHead.hover()
    await expect.poll(() => styleValue(groupHead, 'background-color')).toBe('rgba(28, 43, 41, 0.04)')
    await expect.poll(() => styleValue(groupHead, 'color')).toBe('rgb(77, 96, 93)')
    await expect.poll(() => styleValue(groupHead.locator('.chev'), 'color')).toBe('rgb(91, 110, 106)')

    const inactiveTab = page.locator('.tab:not(.is-active)')
    await inactiveTab.hover()
    await expect.poll(() => styleValue(inactiveTab, 'background-color')).toBe('rgba(28, 43, 41, 0.06)')
    await expect.poll(() => styleValue(inactiveTab, 'color')).toBe('rgb(53, 71, 68)')
    // 悬停时露出的关闭按钮随主题换成墨色图标与低透明墨色悬停底。
    const close = inactiveTab.locator('.tab__close')
    await expect.poll(() => styleValue(close, 'color')).toBe('rgb(113, 129, 125)')
    await expect.poll(() => styleValue(close, 'opacity')).toBe('1')
    await close.hover()
    await expect.poll(() => styleValue(close, 'background-color')).toBe('rgba(28, 43, 41, 0.1)')
    await expect.poll(() => styleValue(close, 'color')).toBe('rgb(53, 71, 68)')

    const newButton = page.getByTestId('rail-new')
    await newButton.hover()
    await expect.poll(() => styleValue(newButton, 'background-color')).toBe('rgba(20, 115, 95, 0.1)')
    await expect.poll(() => styleValue(newButton, 'color')).toBe('rgb(14, 101, 84)')
    await expect.poll(() => styleValue(newButton, 'box-shadow')).toContain('rgba(20, 115, 95, 0.35)')

    const footButton = page.getByTestId('rail-settings')
    await footButton.hover()
    await expect.poll(() => styleValue(footButton, 'background-color')).toBe('rgba(28, 43, 41, 0.06)')
    await expect.poll(() => styleValue(footButton, 'color')).toBe('rgb(53, 71, 68)')
    await page.mouse.move(640, 300)

    // —— 收起窄条沿用雾青表面，不留下深色竖条 ——
    await page.getByTestId('rail-collapse').click()
    await expect(page.getByTestId('rail')).toBeHidden()
    const collapsed = await page.evaluate(() => {
      const column = document.querySelector('.rail-column')
      if (!column) throw new Error('缺少 .rail-column')
      const style = getComputedStyle(column)
      return { width: style.width, background: style.backgroundColor }
    })
    expect(collapsed).toEqual({ width: '56px', background: 'rgb(237, 242, 241)' })
    await page.getByTestId('rail-collapse').click()
    await expect(page.getByTestId('rail')).toBeVisible()
    await page.mouse.move(640, 300)

    // —— 切回深色恢复基线 ——
    const settingsBack = await selectTheme(page, 'dark')
    await expect.poll(() => readRailState(page), { timeout: 10_000 }).toEqual(dark)
    await settingsBack.getByRole('button', { name: '关闭' }).click()
    await expect(settingsBack).toHaveCount(0)
    await expect.poll(() => readRailState(page)).toEqual(dark)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('浅色会话栏：键盘焦点、重命名输入、滚动条与宽度分隔条清楚可读', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-theme-rail-states-'))
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await createLocalSession(page)
    await expect(page.getByRole('tab')).toHaveCount(2)
    const settings = await selectTheme(page, 'light')
    await settings.getByRole('button', { name: '关闭' }).click()
    await expect(settings).toHaveCount(0)

    const railBg = await styleValue(page.locator('.rail-column'), 'background-color')
    expect(railBg).toBe('rgb(237, 242, 241)')
    const focus = { 'outline-style': 'solid', 'outline-color': 'rgb(20, 115, 95)' }
    for (const locator of [
      page.getByTestId('rail-new'),
      page.locator('.group__head').first(),
      page.locator('.tab__label').first(),
      page.getByTestId('rail-settings'),
      page.getByTestId('rail-hosts'),
    ]) {
      await focusByKeyboard(page, locator)
      expect(await styleOf(locator, ['outline-style', 'outline-color'])).toEqual(focus)
      expect(contrastRatio(await styleValue(locator, 'outline-color'), railBg)).toBeGreaterThanOrEqual(3)
    }

    // 宽度分隔条的强调线只在键盘聚焦时露出，浅色下用深翡翠。
    const resize = page.getByRole('separator', { name: '调整会话栏宽度' })
    await focusByKeyboard(page, resize)
    await expect
      .poll(() => styleValue(resize, 'background-color', '::after'))
      .toBe('rgb(20, 115, 95)')
    await expect.poll(() => styleValue(resize, 'opacity', '::after')).toBe('1')
    expect(
      compositeRatio(await styleValue(resize, 'background-color', '::after'), railBg, Number(await styleValue(resize, 'opacity', '::after'))),
    ).toBeGreaterThanOrEqual(3)

    // 文字与小号辅助文字在雾青表面上的对比度底线。
    for (const locator of [page.locator('.group__name'), page.locator('.tab:not(.is-active) .tab__name')]) {
      expect(contrastRatio(await styleValue(locator, 'color'), railBg)).toBeGreaterThanOrEqual(4.5)
    }
    expect(contrastRatio(await styleValue(page.locator('.tab.is-active .tab__name'), 'color'), railBg)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(await styleValue(page.locator('.group__count'), 'color'), railBg)).toBeGreaterThanOrEqual(4.5)

    // 重命名输入框：浅色字段表面 + 主墨色 + 清楚的边界与焦点。
    await page.locator('.tab').first().dblclick()
    const rename = page.getByLabel('会话名称')
    await expect(rename).toBeVisible()
    expect(await styleOf(rename, ['background-color', 'color', 'border-top-color', 'outline-color'])).toEqual({
      'background-color': 'rgb(252, 253, 252)',
      color: 'rgb(28, 43, 41)',
      'border-top-color': 'rgb(15, 93, 77)',
      'outline-color': 'rgb(20, 115, 95)',
    })
    await rename.press('Escape')
    await expect(rename).toHaveCount(0)

    // 自定义滚动条使用同一组滚动条令牌，不再是白色透明叠层。
    await page.mouse.move(640, 300)
    const thumb = await page.locator('.rail__scroll').evaluate((element) => {
      return getComputedStyle(element, '::-webkit-scrollbar-thumb').backgroundColor
    })
    expect(thumb).toBe('rgba(28, 43, 41, 0.22)')
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('浅色会话栏的连接状态点：连接中、已连接、失败与已断开都清楚可辨', async () => {
  test.setTimeout(240_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-theme-rail-dots-'))
  const server = await startTestSshServer({ sftp: new VirtualFs({ '/etc': 'dir' }) })
  try {
    await mkdir(join(userData, '.ssh'), { recursive: true })
    await writeFile(
      join(userData, '.ssh', 'config'),
      ['Host imported-box', '  HostName 127.0.0.1', `  Port ${server.port}`, '  User tester', ''].join('\n'),
      'utf8',
    )
    const app = await launch(userData)
    try {
      const page = await app.firstWindow()
      await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
      const settings = await selectTheme(page, 'light')
      await settings.getByRole('button', { name: '关闭' }).click()
      await expect(settings).toHaveCount(0)
      const railBg = await styleValue(page.locator('.rail-column'), 'background-color')

      // 已连接的本地会话：成功色实心点。
      const localConnected = page.getByTestId('tab-本地终端').locator('.dot--connected')
      await expect.poll(() => styleValue(localConnected, 'background-color')).toBe('rgb(22, 111, 80)')
      expect(contrastRatio(await styleValue(localConnected, 'background-color'), railBg)).toBeGreaterThanOrEqual(3)

      await page.getByRole('button', { name: '主机' }).click()
      const hosts = page.getByRole('dialog', { name: '主机管理' })
      await expect(hosts).toBeVisible()
      await hosts.getByRole('button', { name: /imported-box/ }).click()
      const importedTab = page.getByTestId('tab-imported-box')
      const password = page.getByRole('dialog', { name: '输入密码' })
      await expect(password).toBeVisible({ timeout: 10_000 })

      // 连接中：强调色实心点 + 淡强调色光晕（等凭据期间）。
      const connecting = importedTab.locator('.dot--connecting')
      await expect(connecting).toBeVisible()
      await expect.poll(() => styleValue(connecting, 'background-color')).toBe('rgb(20, 115, 95)')
      expect(await styleValue(connecting, 'box-shadow')).toContain('rgba(20, 115, 95, 0.18)')
      expect(contrastRatio(await styleValue(connecting, 'background-color'), railBg)).toBeGreaterThanOrEqual(3)

      await password.getByLabel('密码').fill('wrong-password')
      await password.getByRole('button', { name: '连接' }).click()
      const fingerprint = page.getByRole('dialog', { name: '确认服务器指纹' })
      await expect(fingerprint).toBeVisible({ timeout: 15_000 })
      await fingerprint.getByRole('button', { name: '信任并继续' }).click()
      const failed = importedTab.locator('.dot--failed')
      await expect(failed).toBeVisible({ timeout: 20_000 })
      await expect.poll(() => styleValue(failed, 'background-color')).toBe('rgb(168, 66, 55)')
      expect(contrastRatio(await styleValue(failed, 'background-color'), railBg)).toBeGreaterThanOrEqual(3)

      // 用正确密码重连：成功色。
      await page.getByRole('button', { name: '重连' }).click()
      await expect(password).toBeVisible({ timeout: 10_000 })
      await password.getByLabel('密码').fill('test-password')
      await password.getByRole('button', { name: '连接' }).click()
      const connected = importedTab.locator('.dot--connected')
      await expect(connected).toBeVisible({ timeout: 20_000 })
      await expect.poll(() => styleValue(connected, 'background-color')).toBe('rgb(22, 111, 80)')

      // 断开后是空心环：描边与背景区分清楚。
      server.dropConnections()
      const closed = importedTab.locator('.dot--closed')
      await expect(closed).toBeVisible({ timeout: 20_000 })
      await expect.poll(() => styleValue(closed, 'background-color')).toBe('rgba(0, 0, 0, 0)')
      const closedShadow = await styleValue(closed, 'box-shadow')
      expect(closedShadow).toContain('rgb(113, 129, 125)')
      expect(contrastRatio('rgb(113, 129, 125)', railBg)).toBeGreaterThanOrEqual(3)
    } finally {
      await app.close()
    }
  } finally {
    await server.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

async function readStatusPalette(page: Page) {
  return await page.evaluate(() => {
    const pick = (selector: string, properties: string[]) => {
      const element = document.querySelector(selector)
      if (!element) throw new Error(`缺少 ${selector}`)
      const style = getComputedStyle(element)
      return Object.fromEntries(properties.map((name) => [name, style.getPropertyValue(name)]))
    }
    return {
      theme: document.documentElement.dataset.theme ?? null,
      bar: pick('[data-testid="statusbar"]', ['background-color', 'border-top-color']),
      label: pick('.metric__label', ['color']),
      icon: pick('.metric__icon', ['color']),
      separator: pick('.metric-sep', ['background-color']),
    }
  })
}

async function metricColors(page: Page): Promise<Record<string, string>> {
  return await page.evaluate(() => {
    const read = (kind: string) => {
      const element = document.querySelector(`[data-testid="metric-${kind}"]`)
      if (!element) throw new Error(`缺少 metric-${kind}`)
      return getComputedStyle(element).color
    }
    return { network: read('network'), cpu: read('cpu'), memory: read('memory') }
  })
}

async function pushMetrics(
  app: ElectronApplication,
  values: { cpu: number | null; memoryUsed: number | null; memoryTotal: number | null; rtt: number | null },
): Promise<void> {
  await app.evaluate(({ BrowserWindow }, metrics) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) throw new Error('没有 BrowserWindow')
    win.webContents.send('metrics:update', { source: { kind: 'local' }, ...metrics })
  }, values)
}

const DARK_STATUS_PALETTE = {
  theme: 'dark',
  bar: {
    'background-color': 'rgba(9, 12, 16, 0.72)',
    'border-top-color': 'rgba(255, 255, 255, 0.055)',
  },
  label: { color: 'rgb(106, 119, 132)' },
  icon: { color: 'rgb(106, 119, 132)' },
  separator: { 'background-color': 'rgba(255, 255, 255, 0.086)' },
}

const LIGHT_STATUS_PALETTE = {
  theme: 'light',
  bar: {
    'background-color': 'rgb(235, 240, 238)',
    'border-top-color': 'rgb(215, 225, 222)',
  },
  label: { color: 'rgb(91, 110, 106)' },
  icon: { color: 'rgb(91, 110, 106)' },
  separator: { 'background-color': 'rgb(195, 208, 204)' },
}

test('浅色状态栏：青石表面、分隔线、图标、标签、数值与正常/警告/危险阈值跟随主题', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-theme-statusbar-'))
  const app = await launch(userData, { CMDPOWER_TEST_METRICS: '1' })
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('statusbar')).toBeVisible()

    // —— 深色基线：青石对应的深色值不变 ——
    expect(await readStatusPalette(page)).toEqual(DARK_STATUS_PALETTE)
    expect(await metricColors(page)).toEqual({
      network: 'rgb(139, 151, 165)',
      cpu: 'rgb(139, 151, 165)',
      memory: 'rgb(139, 151, 165)',
    })

    // —— 设置弹框仍开着时，状态栏已换成青石表面与深墨文字 ——
    const settings = await selectTheme(page, 'light')
    await expect.poll(() => readStatusPalette(page), { timeout: 10_000 }).toEqual(LIGHT_STATUS_PALETTE)
    expect(await metricColors(page)).toEqual({
      network: 'rgb(77, 96, 93)',
      cpu: 'rgb(77, 96, 93)',
      memory: 'rgb(77, 96, 93)',
    })
    await settings.getByRole('button', { name: '关闭' }).click()
    await expect(settings).toHaveCount(0)

    // 文字与图形各自在青石表面上的对比度底线。
    const bg = LIGHT_STATUS_PALETTE.bar['background-color']
    expect(contrastRatio(LIGHT_STATUS_PALETTE.label.color, bg)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(LIGHT_STATUS_PALETTE.icon.color, bg)).toBeGreaterThanOrEqual(3)
    expect(contrastRatio('rgb(77, 96, 93)', bg)).toBeGreaterThanOrEqual(4.5)

    // —— 注入混合读数：网络正常、CPU 警告、内存危险，只染对应数值 ——
    await pushMetrics(app, { cpu: 75, memoryUsed: 15, memoryTotal: 16, rtt: 24 })
    const network = page.getByTestId('metric-network')
    const cpu = page.getByTestId('metric-cpu')
    const memory = page.getByTestId('metric-memory')
    await expect(network).toHaveText('24 ms')
    await expect(network).toHaveAttribute('data-level', 'ok')
    await expect.poll(() => styleValue(network, 'color')).toBe('rgb(22, 111, 80)')
    await expect(cpu).toHaveText('75%')
    await expect(cpu).toHaveAttribute('data-level', 'warn')
    await expect.poll(() => styleValue(cpu, 'color')).toBe('rgb(130, 84, 16)')
    await expect(memory).toHaveText('15.0 / 16 GB')
    await expect(memory).toHaveAttribute('data-level', 'danger')
    await expect.poll(() => styleValue(memory, 'color')).toBe('rgb(168, 66, 55)')
    for (const color of ['rgb(22, 111, 80)', 'rgb(130, 84, 16)', 'rgb(168, 66, 55)']) {
      expect(contrastRatio(color, bg)).toBeGreaterThanOrEqual(4.5)
    }

    // —— 切回深色：表面恢复基线，阈值仍用各自深色状态色 ——
    const settingsBack = await selectTheme(page, 'dark')
    await expect.poll(() => readStatusPalette(page), { timeout: 10_000 }).toEqual(DARK_STATUS_PALETTE)
    await expect.poll(() => styleValue(network, 'color')).toBe('rgb(111, 207, 159)')
    await expect.poll(() => styleValue(cpu, 'color')).toBe('rgb(221, 177, 110)')
    await expect.poll(() => styleValue(memory, 'color')).toBe('rgb(226, 131, 122)')
    await settingsBack.getByRole('button', { name: '关闭' }).click()
    await expect(settingsBack).toHaveCount(0)
    await pushMetrics(app, { cpu: null, memoryUsed: null, memoryTotal: null, rtt: null })
    await expect.poll(() => metricColors(page)).toEqual({
      network: 'rgb(139, 151, 165)',
      cpu: 'rgb(139, 151, 165)',
      memory: 'rgb(139, 151, 165)',
    })
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

async function readBrandLockup(page: Page) {
  return await page.evaluate(() => {
    const read = (id: string) => {
      const gradient = document.getElementById(id)
      if (!gradient) throw new Error(`缺少渐变 #${id}`)
      return [...gradient.querySelectorAll('stop')].map((stop) => {
        const style = getComputedStyle(stop)
        return {
          offset: stop.getAttribute('offset') ?? '0',
          color: style.getPropertyValue('stop-color'),
          opacity: style.getPropertyValue('stop-opacity'),
        }
      })
    }
    const lockup = document.querySelector('[data-testid="brand-lockup"]')
    const head = document.querySelector('.rail__head')
    if (!lockup || !head) throw new Error('缺少品牌锁版或会话栏头部')
    const lockupStyle = getComputedStyle(lockup)
    return {
      word: read('brand-lockup-word'),
      graphics: {
        glass: read('brand-lockup-glass'),
        edge: read('brand-lockup-edge'),
        wave: read('brand-lockup-wave'),
      },
      watermark: {
        glass: read('brand-mark-glass'),
        edge: read('brand-mark-edge'),
        wave: read('brand-mark-wave'),
      },
      plate: {
        lockupBackground: lockupStyle.backgroundColor,
        lockupBackgroundImage: lockupStyle.backgroundImage,
        headBackground: getComputedStyle(head).backgroundColor,
      },
      railBackground: getComputedStyle(document.querySelector('.rail-column') as Element).backgroundColor,
    }
  })
}

test('品牌锁版：浅色只把 cmdpower 字标换成深墨到深青绿渐变，图形标保持原色且无深色底板', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-theme-brand-'))
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('brand-lockup')).toBeVisible()
    await page.mouse.move(640, 300)

    const dark = await readBrandLockup(page)
    expect(dark.word).toEqual([
      { offset: '0', color: 'rgb(255, 255, 255)', opacity: '1' },
      { offset: '1', color: 'rgb(198, 212, 255)', opacity: '1' },
    ])
    expect(dark.graphics.glass[0]).toEqual({ offset: '0', color: 'rgb(84, 201, 255)', opacity: '0.78' })
    expect(dark.graphics.glass[2]).toEqual({ offset: '1', color: 'rgb(162, 61, 255)', opacity: '0.85' })
    expect(dark.graphics.edge[1]?.color).toBe('rgb(130, 155, 255)')
    expect(dark.graphics.wave[2]?.color).toBe('rgb(177, 42, 255)')
    expect(dark.watermark.glass[0]).toEqual({ offset: '0', color: 'rgb(89, 200, 255)', opacity: '0.72' })
    expect(dark.watermark.wave[2]?.color).toBe('rgb(181, 43, 255)')
    expect(dark.plate).toEqual({
      lockupBackground: 'rgba(0, 0, 0, 0)',
      lockupBackgroundImage: 'none',
      headBackground: 'rgba(0, 0, 0, 0)',
    })

    // 设置弹框仍开着时字标立即变深；图形标与锁版无底板不随主题改变。
    const settings = await selectTheme(page, 'light')
    await expect
      .poll(async () => (await readBrandLockup(page)).word, { timeout: 10_000 })
      .toEqual([
        { offset: '0', color: 'rgb(28, 43, 41)', opacity: '1' },
        { offset: '1', color: 'rgb(15, 93, 77)', opacity: '1' },
      ])
    const light = await readBrandLockup(page)
    expect(light.graphics).toEqual(dark.graphics)
    expect(light.watermark).toEqual(dark.watermark)
    expect(light.plate).toEqual(dark.plate)
    expect(light.railBackground).toBe('rgb(237, 242, 241)')
    for (const stop of light.word) {
      expect(contrastRatio(stop.color, light.railBackground)).toBeGreaterThanOrEqual(4.5)
    }
    await settings.getByRole('button', { name: '关闭' }).click()
    await expect(settings).toHaveCount(0)
    await page.mouse.move(640, 300)

    // 切回深色恢复原有白色到浅蓝渐变。
    const settingsBack = await selectTheme(page, 'dark')
    await expect.poll(() => readBrandLockup(page), { timeout: 10_000 }).toEqual(dark)
    await settingsBack.getByRole('button', { name: '关闭' }).click()
    await expect(settingsBack).toHaveCount(0)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})
