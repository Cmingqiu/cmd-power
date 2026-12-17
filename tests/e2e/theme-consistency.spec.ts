import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'

async function launch(userData: string, home = userData): Promise<ElectronApplication> {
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

async function openSettings(page: Page) {
  await page.getByTestId('rail-settings').click()
  const dialog = page.getByRole('dialog', { name: '设置' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function chooseTheme(page: Page, theme: 'dark' | 'light') {
  const existing = page.getByRole('dialog', { name: '设置' })
  const dialog = (await existing.count()) > 0 ? existing : await openSettings(page)
  await dialog.getByRole('tab', { name: '外观' }).click()
  await dialog.getByLabel('应用主题').selectOption(theme)
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  return dialog
}

async function focusByKeyboard(page: Page, target: string | Locator): Promise<void> {
  const locator = typeof target === 'string' ? page.locator(target) : target
  await locator.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(locator).toBeFocused()
}

type Rgba = [number, number, number, number]

function parseRgba(value: string): Rgba {
  const match = /rgba?\(([^)]+)\)/i.exec(value)
  if (!match) throw new Error(`无法解析颜色：${value}`)
  const channels = match[1]!.split(/[\s,/]+/).filter(Boolean).map(Number)
  return [channels[0] ?? 0, channels[1] ?? 0, channels[2] ?? 0, channels[3] ?? 1]
}

function overColor(foreground: Rgba, background: Rgba): Rgba {
  const alpha = foreground[3] + background[3] * (1 - foreground[3])
  if (alpha === 0) return [0, 0, 0, 0]
  return [
    (foreground[0] * foreground[3] + background[0] * background[3] * (1 - foreground[3])) / alpha,
    (foreground[1] * foreground[3] + background[1] * background[3] * (1 - foreground[3])) / alpha,
    (foreground[2] * foreground[3] + background[2] * background[3] * (1 - foreground[3])) / alpha,
    alpha,
  ]
}

function luminanceOf(color: Rgba): number {
  const channels = color.slice(0, 3).map((channel) => {
    const normalized = channel / 255
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * (channels[0] ?? 0) + 0.7152 * (channels[1] ?? 0) + 0.0722 * (channels[2] ?? 0)
}

function contrastOf(first: Rgba, second: Rgba): number {
  const lighter = Math.max(luminanceOf(first), luminanceOf(second))
  const darker = Math.min(luminanceOf(first), luminanceOf(second))
  return (lighter + 0.05) / (darker + 0.05)
}

function gradientColors(image: string): Rgba[] {
  return (image.match(/rgba?\([^)]+\)/g) ?? []).map(parseRgba)
}

/** 读取选中项左侧指示条（::before 渐变）对其实际选中底的最不利对比度。 */
async function selectionIndicatorContrast(page: Page, itemSelector: string, surfaceSelector: string): Promise<number> {
  const item = await page.locator(itemSelector).evaluate((element) => {
    const style = getComputedStyle(element)
    const indicator = getComputedStyle(element, '::before')
    return {
      background: style.backgroundColor,
      backgroundImage: style.backgroundImage,
      indicatorImage: indicator.backgroundImage,
      indicatorOpacity: Number(indicator.opacity),
    }
  })
  const surface = parseRgba(await page.locator(surfaceSelector).first().evaluate((element) => getComputedStyle(element).backgroundColor))
  let candidates: Rgba[] = [surface]
  const background = parseRgba(item.background)
  if (background[3] > 0) candidates = candidates.map((candidate) => overColor(background, candidate))
  const backgroundStops = gradientColors(item.backgroundImage).filter((stop) => stop[3] > 0)
  if (backgroundStops.length > 0) {
    candidates = candidates.flatMap((candidate) => backgroundStops.map((stop) => overColor(stop, candidate)))
  }
  const indicatorStops = gradientColors(item.indicatorImage)
  if (indicatorStops.length === 0 || item.indicatorOpacity === 0) throw new Error(`${itemSelector} 没有可见的选中指示条`)
  let minimum = Number.POSITIVE_INFINITY
  for (const candidate of candidates) {
    for (const stop of indicatorStops) {
      const foreground: Rgba = [stop[0], stop[1], stop[2], stop[3] * item.indicatorOpacity]
      minimum = Math.min(minimum, contrastOf(overColor(foreground, candidate), candidate))
    }
  }
  return minimum
}

type Measured = {
  color: string
  background: string
  contrast: number
  opacity: number
}

/**
 * 读取真实渲染元素的计算颜色，沿祖先逐层合成半透明底与渐变端点，取最不利背景下的对比度。
 * 与主题令牌单测互补：这里验证的是组件实际落到屏幕上的颜色和透明度。
 */
async function textContrast(locator: Locator): Promise<Measured> {
  return await locator.first().evaluate((element) => {
    type Rgba = [number, number, number, number]
    const parseColor = (value: string): Rgba => {
      if (!value || value === 'transparent') return [0, 0, 0, 0]
      const match = /rgba?\(([^)]+)\)/i.exec(value)
      if (!match) throw new Error(`无法解析颜色：${value}`)
      const channels = match[1]!.split(/[\s,/]+/).filter(Boolean).map(Number)
      return [channels[0] ?? 0, channels[1] ?? 0, channels[2] ?? 0, channels[3] ?? 1]
    }
    const over = (foreground: Rgba, background: Rgba): Rgba => {
      const alpha = foreground[3] + background[3] * (1 - foreground[3])
      if (alpha === 0) return [0, 0, 0, 0]
      return [
        (foreground[0] * foreground[3] + background[0] * background[3] * (1 - foreground[3])) / alpha,
        (foreground[1] * foreground[3] + background[1] * background[3] * (1 - foreground[3])) / alpha,
        (foreground[2] * foreground[3] + background[2] * background[3] * (1 - foreground[3])) / alpha,
        alpha,
      ]
    }
    const luminance = (color: Rgba): number => {
      const channels = color.slice(0, 3).map((channel) => {
        const normalized = channel / 255
        return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * (channels[0] ?? 0) + 0.7152 * (channels[1] ?? 0) + 0.0722 * (channels[2] ?? 0)
    }
    const ratio = (foreground: Rgba, background: Rgba): number => {
      const lighter = Math.max(luminance(foreground), luminance(background))
      const darker = Math.min(luminance(foreground), luminance(background))
      return (lighter + 0.05) / (darker + 0.05)
    }

    const chain: Element[] = []
    for (let node: Element | null = element; node; node = node.parentElement) chain.push(node)
    chain.reverse()
    let candidates: Rgba[] = [[255, 255, 255, 1]]
    for (const node of chain) {
      const style = getComputedStyle(node)
      const backgroundColor = parseColor(style.backgroundColor)
      if (backgroundColor[3] > 0) candidates = candidates.map((candidate) => over(backgroundColor, candidate))
      if (style.backgroundImage.includes('gradient')) {
        const stops = (style.backgroundImage.match(/rgba?\([^)]+\)/g) ?? []).map(parseColor).filter((stop) => stop[3] > 0)
        if (stops.length > 0) {
          const next: Rgba[] = []
          for (const candidate of candidates) for (const stop of stops) next.push(over(stop, candidate))
          next.sort((a, b) => luminance(a) - luminance(b))
          candidates = [next[0]!, next[next.length - 1]!]
        }
      }
    }

    let opacity = 1
    for (let node: Element | null = element; node; node = node.parentElement) {
      opacity *= Number(getComputedStyle(node).opacity)
    }
    const style = getComputedStyle(element)
    const ink = parseColor(style.color)
    const effective: Rgba = [ink[0], ink[1], ink[2], ink[3] * opacity]
    let worst = { background: candidates[0]!, contrast: Number.POSITIVE_INFINITY }
    for (const background of candidates) {
      const value = ratio(over(effective, background), background)
      if (value < worst.contrast) worst = { background, contrast: value }
    }
    return {
      color: style.color,
      opacity,
      background: worst.background.map((channel, index) => (index === 3 ? Number(channel.toFixed(2)) : Math.round(channel))).join(','),
      contrast: worst.contrast,
    }
  })
}

type Handle = { color: string; opacity: number; contrast: number }

/** 读取分隔条强调线（含伪元素）与透明度的实际合成结果，并对其相邻表面计算对比度。 */
async function handleContrast(
  handle: Locator,
  surface: Locator,
  pseudo?: string,
): Promise<Handle> {
  const handleColor = await handle.evaluate((element, args) => {
    const style = getComputedStyle(element, args.pseudo ?? null)
    return { color: style.backgroundColor, opacity: Number(style.opacity) }
  }, { pseudo: pseudo ?? null })
  const surfaceColor = await surface.evaluate((element) => getComputedStyle(element).backgroundColor)
  const parse = (value: string): [number, number, number, number] => {
    const match = /rgba?\(([^)]+)\)/i.exec(value)
    if (!match) throw new Error(`无法解析颜色：${value}`)
    const channels = match[1]!.split(/[\s,/]+/).filter(Boolean).map(Number)
    return [channels[0] ?? 0, channels[1] ?? 0, channels[2] ?? 0, channels[3] ?? 1]
  }
  const foreground = parse(handleColor.color)
  const background = parse(surfaceColor)
  const alpha = foreground[3] * handleColor.opacity
  const blended: [number, number, number, number] = [
    foreground[0] * alpha + background[0] * (1 - alpha),
    foreground[1] * alpha + background[1] * (1 - alpha),
    foreground[2] * alpha + background[2] * (1 - alpha),
    1,
  ]
  const component = (channel: number): number => {
    const normalized = channel / 255
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
  }
  const luminance = (color: readonly number[]): number =>
    0.2126 * component(color[0] ?? 0) + 0.7152 * component(color[1] ?? 0) + 0.0722 * component(color[2] ?? 0)
  const lighter = Math.max(luminance(blended), luminance(background))
  const darker = Math.min(luminance(blended), luminance(background))
  return {
    color: handleColor.color,
    opacity: handleColor.opacity,
    contrast: (lighter + 0.05) / (darker + 0.05),
  }
}

test('浅色叠层上的辅助文字与分栏焦点手柄达到对比度底线，切回深色保持原基线', async () => {
  test.setTimeout(240_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-theme-consistency-text-'))
  const home = await mkdtemp(join(tmpdir(), 'cmdpower-theme-consistency-home-'))
  let app: ElectronApplication | undefined
  try {
    const project = join(home, 'project-alpha')
    await mkdir(join(project, 'src'), { recursive: true })
    await writeFile(join(project, 'readme.md'), '# alpha\n'.repeat(24), 'utf8')
    await writeFile(join(project, 'src', 'index.ts'), 'export const value = 1\n', 'utf8')
    await writeFile(join(userData, 'settings.json'), JSON.stringify({ localShell: 'cmd.exe', theme: 'light' }), 'utf8')
    app = await launch(userData, home)
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    // 当前会话的选中指示条：渐变两端对淡青绿选中底的对比度都要达到 3:1。
    expect(await selectionIndicatorContrast(page, '.tab.is-active', '.rail-column')).toBeGreaterThanOrEqual(3)
    const panel = page.locator('[data-testid="files-pane"][aria-hidden="false"]')
    await expect(panel).toBeVisible({ timeout: 20_000 })
    const projectRow = panel.getByTestId(`tree-row-${project}`)
    await expect(projectRow).toBeVisible({ timeout: 20_000 })
    await projectRow.click()
    const fileRow = panel.getByTestId(`tree-row-${join(project, 'readme.md')}`)
    await expect(fileRow).toBeVisible({ timeout: 10_000 })
    await fileRow.click()
    await expect(fileRow).toHaveClass(/file-row--selected/)
    await page.mouse.move(3, 3)
    await expect.poll(async () => (await fileRow.evaluate((el) => getComputedStyle(el).backgroundColor))).toBe('rgba(20, 115, 95, 0.1)')

    // 选中文件的辅助信息落在淡强调底上；弱墨色直接叠上去只有约 4.29:1。
    const size = fileRow.locator('.file-row__size')
    await expect(size).toBeVisible()
    await expect
      .poll(async () => (await textContrast(size)).contrast, { timeout: 5_000 })
      .toBeGreaterThanOrEqual(4.5)

    // 两条分隔条的键盘焦点只用强调色 + 透明度表达，按实际合成后的颜色算。
    const rail = page.locator('.rail-column')
    const resize = page.getByRole('separator', { name: '调整会话栏宽度' })
    await focusByKeyboard(page, resize)
    // 强调线有 0.16s 的透明度过渡：等它完全露出再量最终对比度。
    await expect
      .poll(async () => (await handleContrast(resize, rail, '::after')).opacity, { timeout: 5_000 })
      .toBe(1)
    expect((await handleContrast(resize, rail, '::after')).contrast).toBeGreaterThanOrEqual(3)

    const splitter = page.locator('.workspace__splitter')
    const terminalHost = page.locator('.terminal-layer--active .terminal-host')
    await focusByKeyboard(page, splitter)
    await expect
      .poll(async () => (await handleContrast(splitter, terminalHost)).opacity, { timeout: 5_000 })
      .toBe(1)
    expect((await handleContrast(splitter, terminalHost)).contrast).toBeGreaterThanOrEqual(3)

    // 弹框头部叠了两层浅墨：Esc 键帽上的辅助文字也按最不利的渐变端计算。
    let settings = await chooseTheme(page, 'light')
    await expect
      .poll(async () => (await textContrast(settings.locator('.dialog__esc'))).contrast, { timeout: 5_000 })
      .toBeGreaterThanOrEqual(4.5)
    // 当前设置分类的选中指示条同样按实际合成后的颜色达到非文本 3:1。
    expect(await selectionIndicatorContrast(page, '.settings-nav__item[aria-selected="true"]', '.settings-nav')).toBeGreaterThanOrEqual(3)

    // 切回深色：新语义角色沿用原值，焦点手柄也恢复原来的透明度。
    settings = await chooseTheme(page, 'dark')
    await expect
      .poll(async () => (await textContrast(settings.locator('.dialog__esc'))).color)
      .toBe('rgb(106, 119, 132)')
    await settings.getByRole('button', { name: '关闭' }).click()
    await expect(settings).toHaveCount(0)
    await expect.poll(async () => (await textContrast(size)).color).toBe('rgb(106, 119, 132)')
    await page.mouse.move(3, 3)
    await focusByKeyboard(page, resize)
    await expect.poll(async () => (await handleContrast(resize, rail, '::after')).opacity).toBe(0.6)
    await focusByKeyboard(page, splitter)
    await expect.poll(async () => (await handleContrast(splitter, terminalHost)).opacity).toBe(0.5)
  } finally {
    await app?.close().catch(() => {})
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('浅色补全浮层的来源标注与输入行虚影按真实透明度达到 4.5:1', async () => {
  test.setTimeout(240_000)
  // 目录名保持短：本地 shell 提示符过长会按终端列数裁掉行内虚影的尾部。
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-tc-comp-'))
  await writeFile(
    join(userData, 'settings.json'),
    JSON.stringify({
      localShell: 'cmd.exe',
      theme: 'light',
      snippets: ['oc-one', 'oc-two', 'oc-three', 'unique-hint'],
    }),
    'utf8',
  )
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    const rows = page.locator('.terminal-layer--active .xterm-rows')
    await expect(rows).toContainText('>', { timeout: 20_000 })
    const textarea = page.locator('.terminal-layer--active .xterm-helper-textarea')
    await textarea.focus()
    await page.keyboard.type('cls')
    await page.keyboard.press('Enter')
    await expect(rows).toContainText('>', { timeout: 10_000 })
    await expect(rows).not.toContainText('cls')
    await page.waitForTimeout(300)
    await textarea.focus()
    await page.keyboard.type('oc')
    const popover = page.getByTestId('completion-popover')
    await expect(popover).toBeVisible({ timeout: 10_000 })
    const source = popover.locator('.completion-popover__row.is-selected .completion-popover__source')
    await expect(source).toHaveText('片段')
    await expect
      .poll(async () => (await textContrast(source)).contrast, { timeout: 5_000 })
      .toBeGreaterThanOrEqual(4.5)
    await page.keyboard.press('Escape')
    await expect(popover).toHaveCount(0)
    await page.waitForTimeout(250)
    await textarea.focus()
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    await page.waitForTimeout(300)
    await page.keyboard.type('uni', { delay: 60 })
    const ghost = page.locator('.terminal-layer--active .hint-ghost')
    await expect(ghost).toBeVisible({ timeout: 10_000 })
    await expect(ghost).toHaveText('que-hint', { timeout: 10_000 })
    await expect.poll(async () => (await textContrast(ghost)).opacity).toBe(1)
    const ghostInfo = await textContrast(ghost)
    expect(ghostInfo.opacity).toBe(1)
    expect(ghostInfo.contrast).toBeGreaterThanOrEqual(4.5)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('浅色已知主机读取失败时沿用错误语义样式并可读', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-theme-consistency-known-error-'))
  // known_hosts 被占用成目录：读取必然失败，用真实 IPC 错误驱动弹框内的错误条。
  await mkdir(join(userData, 'known_hosts'), { recursive: true })
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ localShell: 'cmd.exe', theme: 'light' }), 'utf8')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('rail-hosts').click()
    const hosts = page.getByRole('dialog', { name: '主机管理' })
    await expect(hosts).toBeVisible()
    await hosts.getByRole('button', { name: '已知主机' }).click()
    const known = page.getByRole('dialog', { name: '已知主机' })
    await expect(known).toBeVisible()
    const error = known.locator('.host-form__error')
    await expect(error).toBeVisible({ timeout: 10_000 })
    await expect(error).toHaveAttribute('role', 'alert')
    await expect(error).not.toBeEmpty()
    expect(
      await error.evaluate((element) => {
        const style = getComputedStyle(element)
        return {
          color: style.color,
          background: style.backgroundColor,
          border: style.borderTopColor,
        }
      }),
    ).toEqual({
      color: 'rgb(168, 66, 55)',
      background: 'rgba(168, 66, 55, 0.09)',
      border: 'rgba(168, 66, 55, 0.35)',
    })
    // 弹框入场动画的遮罩透明度也计入实际渲染：等它稳定到 1 后再计算。
    await expect.poll(async () => (await textContrast(error)).opacity).toBe(1)
    expect((await textContrast(error)).contrast).toBeGreaterThanOrEqual(4.5)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

function expectInsideViewport(
  box: { x: number; y: number; width: number; height: number } | null,
  width: number,
  height: number,
  label: string,
): void {
  if (!box) throw new Error(`${label} 没有布局盒`)
  expect(box.x, `${label} 左缘`).toBeGreaterThanOrEqual(0)
  expect(box.y, `${label} 上缘`).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width, `${label} 右缘`).toBeLessThanOrEqual(width)
  expect(box.y + box.height, `${label} 下缘`).toBeLessThanOrEqual(height)
}

test('960×640 与 1280×800：深浅两套主题的工作台、设置与主机弹框不溢出且关键控件完整可见', async () => {
  test.setTimeout(240_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-theme-consistency-viewport-'))
  const home = await mkdtemp(join(tmpdir(), 'cmdpower-theme-consistency-viewport-home-'))
  let app: ElectronApplication | undefined
  try {
    await mkdir(join(home, 'project-alpha'), { recursive: true })
    await writeFile(join(home, 'project-alpha', 'readme.md'), '# alpha\n', 'utf8')
    await writeFile(join(userData, 'settings.json'), JSON.stringify({ localShell: 'cmd.exe', theme: 'light' }), 'utf8')
    app = await launch(userData, home)
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-testid="files-pane"][aria-hidden="false"]')).toBeVisible({ timeout: 20_000 })

    for (const [width, height] of [[1280, 800], [960, 640]] as const) {
      await app.evaluate(({ BrowserWindow }, size) => {
        BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height)
      }, { width, height })
      await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([width, height])

      for (const theme of ['light', 'dark'] as const) {
        const settings = await chooseTheme(page, theme)
        await page.waitForTimeout(300)
        const dialog = settings.locator('.dialog')
        expectInsideViewport(await dialog.boundingBox(), width, height, `${width}-${theme} 设置弹框`)
        expectInsideViewport(await settings.getByRole('button', { name: '关闭' }).boundingBox(), width, height, `${width}-${theme} 设置关闭键`)
        expect(await settings.locator('.settings-panel').evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
        expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
        await settings.getByRole('button', { name: '关闭' }).click()
        await expect(settings).toHaveCount(0)
        await page.waitForTimeout(150)

        const shell = await page.evaluate(() => {
          const box = (selector: string) => {
            const rect = document.querySelector(selector)?.getBoundingClientRect()
            return rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null
          }
          return {
            rail: box('.rail-column'),
            ctxbar: box('.ctxbar'),
            files: box('.file-pane'),
            status: box('.statusbar'),
            docWidth: document.documentElement.scrollWidth,
          }
        })
        expect(shell.docWidth).toBeLessThanOrEqual(width)
        for (const [name, box] of Object.entries({ rail: shell.rail, ctxbar: shell.ctxbar, files: shell.files, status: shell.status })) {
          expectInsideViewport(box, width, height, `${width}-${theme} ${name}`)
        }

        await page.getByTestId('rail-hosts').click()
        const hosts = page.getByRole('dialog', { name: '主机管理' })
        await expect(hosts).toBeVisible()
        await page.waitForTimeout(300)
        expectInsideViewport(await hosts.locator('.dialog').boundingBox(), width, height, `${width}-${theme} 主机弹框`)
        for (const [name, locator] of Object.entries({
          关闭: hosts.getByRole('button', { name: '关闭' }),
          本地终端: hosts.getByRole('button', { name: '本地终端' }),
          添加主机: hosts.getByRole('button', { name: '添加主机' }),
        })) {
          await expect(locator, `${width}-${theme} ${name}`).toBeVisible()
          expectInsideViewport(await locator.boundingBox(), width, height, `${width}-${theme} ${name}`)
        }
        expect(await hosts.locator('.dialog__body').evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
        await page.keyboard.press('Escape')
        await expect(hosts).toHaveCount(0)
        await page.waitForTimeout(150)
      }
    }
  } finally {
    await app?.close().catch(() => {})
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
})
