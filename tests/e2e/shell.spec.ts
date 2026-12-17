import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'

/** R11：每个 e2e spec 自带内联启动器，不引入共享 helper 模块。 */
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

async function createUserData(prefix: string): Promise<string> {
  return await mkdtemp(join(tmpdir(), prefix))
}

function activeRows(page: Page) {
  return page.locator('.terminal-layer--active .xterm-rows')
}

async function sendToLatestPort(page: Page, text: string): Promise<void> {
  await page.evaluate((value) => {
    const ports = (window as unknown as { __termPorts?: MessagePort[] }).__termPorts
    const port = ports?.[ports.length - 1]
    if (!port) throw new Error('还没有可用的终端端口')
    port.postMessage({ t: 'input', data: new TextEncoder().encode(value).buffer })
  }, text)
}

async function waitForPortCount(page: Page, count: number): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __termPorts?: MessagePort[] }).__termPorts?.length ?? 0), {
      timeout: 20_000,
    })
    .toBeGreaterThanOrEqual(count)
}

type HighlightGeometry = {
  bufferType: string
  cursorRow: number
  offsetY: number
  expectedY: number
  width: number
  expectedWidth: number
}

/** 读当前行高亮 decoration 的几何与光标行，验证「整行、锚在光标行」。DOM renderer 下 decoration 是透明 DOM 锚点。 */
async function highlightGeometry(page: Page): Promise<HighlightGeometry | null> {
  return page.evaluate(() => {
    type Cell = { width?: number; height?: number }
    type Term = {
      cols: number
      buffer: { active: { type: string; cursorY: number; baseY: number; viewportY: number } }
      _core?: { _renderService?: { dimensions?: { css?: { cell?: Cell } } } }
    }
    const term = (window as unknown as { __term?: Term }).__term
    const screen = document.querySelector('.terminal-layer--active .xterm-screen')
    const decoration = document.querySelector('.terminal-layer--active .xterm-decoration')
    if (!term || !(screen instanceof HTMLElement) || !(decoration instanceof HTMLElement)) return null
    const active = term.buffer.active
    const cell = term._core?._renderService?.dimensions?.css?.cell
    const screenRect = screen.getBoundingClientRect()
    const decoRect = decoration.getBoundingClientRect()
    const row = active.cursorY + active.baseY - active.viewportY
    return {
      bufferType: active.type,
      cursorRow: row,
      offsetY: decoRect.top - screenRect.top,
      expectedY: row * (cell?.height ?? 0),
      width: decoRect.width,
      expectedWidth: term.cols * (cell?.width ?? 0),
    }
  })
}

async function highlightAligned(page: Page): Promise<boolean> {
  const geometry = await highlightGeometry(page)
  if (!geometry || geometry.bufferType !== 'normal') return false
  return Math.abs(geometry.offsetY - geometry.expectedY) <= 1.5 && Math.abs(geometry.width - geometry.expectedWidth) <= 2
}

/** 光标行里铺上深色主题实色 #12161b 的单元格数（DOM renderer 会裁剪行尾无内容单元格，所以只断言 >0）。 */
async function coloredCursorCells(page: Page): Promise<number> {
  return page.evaluate(() => {
    type Term = { buffer: { active: { cursorY: number; baseY: number; viewportY: number } } }
    const term = (window as unknown as { __term?: Term }).__term
    if (!term) throw new Error('__term 未暴露')
    const active = term.buffer.active
    const row = active.cursorY + active.baseY - active.viewportY
    const rows = document.querySelectorAll('.terminal-layer--active .xterm-rows > div')
    const cells = [...(rows[row]?.querySelectorAll('span') ?? [])]
    return cells.filter((cell) => getComputedStyle(cell).backgroundColor === 'rgb(18, 22, 27)').length
  })
}

test('上下文栏展示名称/路径/状态，窗口无标题栏且只有一条上下文栏', async () => {
  test.setTimeout(180_000)
  const userData = await createUserData('cmdpower-shell-')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    const ctxbar = page.getByTestId('ctxbar')
    await expect(ctxbar).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('ctxbar-name')).toHaveText('本地终端')
    await expect(page.getByTestId('ctxbar-path')).not.toHaveText('')
    await expect(page.getByTestId('ctxbar-path')).not.toContainText('undefined')
    await expect(page.getByTestId('ctxbar-state')).toContainText(/已连接|连接中/)

    // —— 无标题栏：左上角直接是品牌锁版，上下文栏在终端列顶部 ——
    await expect(page.locator('.titlebar')).toHaveCount(0)
    const brand = await page.getByTestId('brand-lockup').boundingBox()
    const ctxbarBox = await ctxbar.boundingBox()
    if (!brand || !ctxbarBox) throw new Error('缺少品牌锁版或上下文栏的布局盒')
    expect(brand.x).toBeLessThan(40)
    expect(brand.y).toBeLessThan(52)
    expect(brand.x).toBeLessThan(ctxbarBox.x)

    // —— 46px、无下边框、不承载标签/搜索/设置等导航，也不提前渲染分支节点 ——
    expect(ctxbarBox.height).toBeGreaterThanOrEqual(45)
    expect(ctxbarBox.height).toBeLessThanOrEqual(47)
    expect(await ctxbar.evaluate((element) => getComputedStyle(element).borderBottomWidth)).toBe('0px')
    // 只禁栏内的标签栏 / 搜索 / 设置·主机入口；右端留给 T7 的窗口控制按钮（最小化/最大化/关闭）。
    expect(await ctxbar.locator('[role="tablist"], [role="tab"], [role="search"], input').count()).toBe(0)
    expect(
      await ctxbar
        .locator('[data-testid="rail-settings"], [data-testid="rail-hosts"], [aria-label="设置"], [aria-label="主机"]')
        .count(),
    ).toBe(0)
    await expect(page.getByTestId('ctxbar-branch')).toHaveCount(0)

    // —— 上下文栏与终端同一表面：底色必须相等，否则顶部会出现一条更暗的带 ——
    // xterm 把主题底色写在实际绘制的 .xterm-scrollable-element 上，取它做对照。
    const terminalSurface = page.locator('.terminal-layer--active .xterm-scrollable-element')
    await expect(terminalSurface).toHaveCount(1)
    const ctxbarBg = await ctxbar.evaluate((element) => getComputedStyle(element).backgroundColor)
    const terminalBg = await terminalSurface.evaluate((element) => getComputedStyle(element).backgroundColor)
    expect(terminalBg).toBe(ctxbarBg)
    // xterm 四周的 padding 带同样是终端表面的一部分，不能露出第三种底色。
    const hostBg = await page
      .locator('.terminal-layer--active .terminal-host')
      .evaluate((element) => getComputedStyle(element).backgroundColor)
    expect(hostBg).toBe(ctxbarBg)
    // 均为设计令牌 --bg-window: #0b0f14。
    expect(terminalBg).toBe('rgb(11, 15, 20)')

    // —— 只有一条上下文栏，终端区没有第二条标签栏 ——
    await expect(ctxbar).toHaveCount(1)
    await expect(page.locator('.terminal-pane [role="tablist"]')).toHaveCount(0)
    await expect(page.locator('main.workspace [role="tablist"]')).toHaveCount(0)

    // —— 状态栏：28px（允许 26–30），横贯整窗 ——
    const statusbar = page.getByTestId('statusbar')
    await expect(statusbar).toBeVisible()
    const statusBox = await statusbar.boundingBox()
    if (!statusBox) throw new Error('状态栏没有 boundingBox')
    expect(statusBox.height).toBeGreaterThanOrEqual(26)
    expect(statusBox.height).toBeLessThanOrEqual(30)
    const viewportWidth = await page.evaluate(() => window.innerWidth)
    expect(Math.abs(statusBox.width - viewportWidth)).toBeLessThanOrEqual(1)
    expect(statusBox.x).toBeLessThanOrEqual(1)
    // 外壳插槽是 div，StatusBar 自己是唯一的 footer：不能出现 footer 套 footer。
    expect(
      await page.evaluate(() => ({
        wrapper: document.querySelector('.shell__statusbar')?.tagName,
        nestedFooters: document.querySelectorAll('footer footer').length,
        footers: document.querySelectorAll('footer').length,
      })),
    ).toEqual({ wrapper: 'DIV', nestedFooters: 0, footers: 1 })
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('本地会话不上报 OSC 7 时路径降级到初始目录，终端输入不受影响', async () => {
  test.setTimeout(180_000)
  const userData = await createUserData('cmdpower-shell-cwd-')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })

    // 默认本地 shell 不主动上报 OSC 7：路径必须落在会话初始目录（这里的临时 HOME），而不是空白。
    const path = page.getByTestId('ctxbar-path')
    await expect(path).toHaveText(userData, { timeout: 20_000 })
    await expect(path).not.toContainText('undefined')

    // 没有目录上报不等于终端不可用：输入仍然走 PTY 并有回显。
    await waitForPortCount(page, 1)
    await sendToLatestPort(page, 'echo ctx-marker\r')
    await expect(activeRows(page)).toContainText('ctx-marker', { timeout: 15_000 })
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('上下文栏最右是三键，最大化状态由主进程事件驱动', async () => {
  test.setTimeout(180_000)
  const userData = await createUserData('cmdpower-shell-controls-')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    const ctxbar = page.getByTestId('ctxbar')
    await expect(ctxbar).toBeVisible({ timeout: 20_000 })

    const minimize = page.getByTestId('window-minimize')
    const maximize = page.getByTestId('window-maximize')
    const close = page.getByTestId('window-close')
    await expect(minimize).toBeVisible()
    await expect(maximize).toBeVisible()
    await expect(close).toBeVisible()
    await expect(minimize).toHaveAttribute('aria-label', '最小化')
    await expect(close).toHaveAttribute('aria-label', '关闭')
    await expect(maximize).toHaveAttribute('aria-label', '最大化')

    // —— 位置：三键都在上下文栏内、按最小化/最大化/关闭从左到右、右端是关闭 ——
    const layout = await ctxbar.evaluate((bar) => {
      const barBox = bar.getBoundingClientRect()
      const buttons = ['window-minimize', 'window-maximize', 'window-close'].map((id) => {
        const node = bar.querySelector(`[data-testid="${id}"]`)
        if (!node) throw new Error(`缺少 ${id}`)
        const box = node.getBoundingClientRect()
        return { id, x: box.x, y: box.y, width: box.width, height: box.height }
      })
      return { bar: { x: barBox.x, y: barBox.y, width: barBox.width, height: barBox.height }, buttons }
    })
    const [minBox, maxBox, closeBox] = layout.buttons
    if (!minBox || !maxBox || !closeBox) throw new Error('窗口控制缺少布局盒')
    for (const box of layout.buttons) {
      expect(box.x).toBeGreaterThanOrEqual(layout.bar.x - 0.5)
      expect(box.x + box.width).toBeLessThanOrEqual(layout.bar.x + layout.bar.width + 0.5)
      expect(box.y).toBeGreaterThanOrEqual(layout.bar.y - 0.5)
      expect(box.y + box.height).toBeLessThanOrEqual(layout.bar.y + layout.bar.height + 0.5)
      // 命中区 24–26px。
      expect(box.width).toBeGreaterThanOrEqual(24)
      expect(box.width).toBeLessThanOrEqual(26)
      expect(box.height).toBeGreaterThanOrEqual(24)
      expect(box.height).toBeLessThanOrEqual(26)
    }
    expect(minBox.x).toBeLessThan(maxBox.x)
    expect(maxBox.x).toBeLessThan(closeBox.x)
    const rightGap = layout.bar.x + layout.bar.width - (closeBox.x + closeBox.width)
    expect(rightGap).toBeGreaterThanOrEqual(0)
    expect(rightGap).toBeLessThanOrEqual(20)

    // —— 无边框：客户区与窗口边界等大；有系统标题栏时内容区会明显更矮 ——
    const bounds = await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (!win) return null
      return { outer: win.getBounds(), inner: win.getContentBounds() }
    })
    if (!bounds) throw new Error('没有可检查的 BrowserWindow')
    expect(bounds.inner.width).toBe(bounds.outer.width)
    expect(bounds.inner.height).toBe(bounds.outer.height)

    // —— 最大化：属性只跟主进程的 window:maximized 事件走，主进程状态可交叉验证 ——
    const mainWindowMaximized = (): Promise<boolean> =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isMaximized() ?? false)
    await expect(maximize).toHaveAttribute('data-maximized', 'false')
    await maximize.click()
    await expect(maximize).toHaveAttribute('data-maximized', 'true', { timeout: 15_000 })
    await expect(maximize).toHaveAttribute('aria-label', '还原')
    await expect.poll(mainWindowMaximized, { timeout: 15_000 }).toBe(true)

    await maximize.click()
    await expect(maximize).toHaveAttribute('data-maximized', 'false', { timeout: 15_000 })
    await expect(maximize).toHaveAttribute('aria-label', '最大化')
    await expect.poll(mainWindowMaximized, { timeout: 15_000 }).toBe(false)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('双击两块拖拽区各切换一次最大化，并保持 app-region 契约', async () => {
  test.setTimeout(180_000)
  const userData = await createUserData('cmdpower-shell-drag-')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    const ctxbar = page.getByTestId('ctxbar')
    await expect(ctxbar).toBeVisible({ timeout: 20_000 })
    const maximize = page.getByTestId('window-maximize')

    // —— drag 契约：两块拖拽区 drag，区内交互元素 no-drag。
    // Chromium 把这两个属性都暴露在 computed style 里（实测 drag/no-drag），因此直接断言渲染结果而不是 CSS 源文本。
    const regions = await page.evaluate(() => {
      const read = (selector: string): { selector: string; webkit: string; app: string } => {
        const element = document.querySelector(selector)
        if (!element) throw new Error(`缺少 ${selector}`)
        const style = getComputedStyle(element)
        return {
          selector,
          webkit: style.getPropertyValue('-webkit-app-region').trim(),
          app: style.getPropertyValue('app-region').trim(),
        }
      }
      return {
        drag: ['.ctxbar', '.rail__head'].map(read),
        noDrag: [
          '.wincontrols',
          '[data-testid="window-minimize"]',
          '[data-testid="window-maximize"]',
          '[data-testid="window-close"]',
          '.rail__new',
        ].map(read),
      }
    })
    for (const region of regions.drag) {
      expect(region.webkit, `${region.selector} 应为 drag`).toBe('drag')
      expect(region.app, `${region.selector} 应为 drag`).toBe('drag')
    }
    for (const region of regions.noDrag) {
      expect(region.webkit, `${region.selector} 应为 no-drag`).toBe('no-drag')
      expect(region.app, `${region.selector} 应为 no-drag`).toBe('no-drag')
    }

    // —— 真实双击由系统 caption 处理（drag 区吞指针事件）；CDP 注入绕过命中测试，只覆盖兜底路径。
    // 用主进程 maximize/unmaximize 事件计数证明每次双击「只切换一次」，而不是靠终点状态自证。
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (!win) throw new Error('没有窗口')
      const state = globalThis as { __maximizeEvents?: string[] }
      state.__maximizeEvents = []
      win.on('maximize', () => state.__maximizeEvents?.push('maximize'))
      win.on('unmaximize', () => state.__maximizeEvents?.push('unmaximize'))
    })
    const maximizeEvents = (): Promise<string[]> =>
      app.evaluate(() => (globalThis as { __maximizeEvents?: string[] }).__maximizeEvents ?? [])
    const mainWindowMaximized = (): Promise<boolean> =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isMaximized() ?? false)

    /** 双击拖拽区空白处：会话栏头部取品牌与新建按钮之间的留白，上下文栏取标题与三键之间。 */
    const doubleClickBlank = async (selector: string): Promise<void> => {
      const region = page.locator(selector)
      const box = await region.boundingBox()
      if (!box) throw new Error(`${selector} 没有布局盒`)
      // 品牌靠左、新建按钮贴右缘（T8），空白只剩两者之间；按实际布局算中点，不写死像素。
      const gapCenter = await page.evaluate((headSelector) => {
        const head = document.querySelector(headSelector)
        const brand = document.querySelector('[data-testid="brand-lockup"]')
        const button = document.querySelector('[data-testid="rail-new"]')
        if (!head || !brand || !button) return 0
        const headBox = head.getBoundingClientRect()
        const brandBox = brand.getBoundingClientRect()
        const buttonBox = button.getBoundingClientRect()
        return (brandBox.right + buttonBox.left) / 2 - headBox.left
      }, selector)
      if (selector === '.rail__head' && gapCenter <= 0) throw new Error('会话栏头部没有可双击的留白')
      const x = selector === '.rail__head' ? gapCenter : 300
      await region.dblclick({ position: { x, y: box.height / 2 } })
    }

    await expect(maximize).toHaveAttribute('data-maximized', 'false')
    expect(await mainWindowMaximized()).toBe(false)

    // 会话栏头部：最大化，再还原。
    await doubleClickBlank('.rail__head')
    await expect(maximize).toHaveAttribute('data-maximized', 'true', { timeout: 15_000 })
    await expect.poll(mainWindowMaximized, { timeout: 15_000 }).toBe(true)
    await expect.poll(maximizeEvents, { timeout: 15_000 }).toEqual(['maximize'])

    await doubleClickBlank('.rail__head')
    await expect(maximize).toHaveAttribute('data-maximized', 'false', { timeout: 15_000 })
    await expect.poll(mainWindowMaximized, { timeout: 15_000 }).toBe(false)
    await expect.poll(maximizeEvents, { timeout: 15_000 }).toEqual(['maximize', 'unmaximize'])

    // 上下文栏空白处同样切换一次：两块拖拽区都接了同一个 hook。
    await doubleClickBlank('.ctxbar')
    await expect(maximize).toHaveAttribute('data-maximized', 'true', { timeout: 15_000 })
    await expect.poll(maximizeEvents, { timeout: 15_000 }).toEqual(['maximize', 'unmaximize', 'maximize'])

    await doubleClickBlank('.ctxbar')
    await expect(maximize).toHaveAttribute('data-maximized', 'false', { timeout: 15_000 })
    await expect.poll(mainWindowMaximized, { timeout: 15_000 }).toBe(false)
    await expect.poll(maximizeEvents, { timeout: 15_000 }).toEqual([
      'maximize',
      'unmaximize',
      'maximize',
      'unmaximize',
    ])
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('点击上下文栏的关闭键结束应用', async () => {
  test.setTimeout(180_000)
  const userData = await createUserData('cmdpower-shell-close-')
  const app = await launch(userData)
  let closed = false
  try {
    const page = await app.firstWindow()
    const close = page.getByTestId('window-close')
    await expect(close).toBeVisible({ timeout: 20_000 })

    // 真实进程关闭：点击后 Electron 应用必须退出，不能只解绑 UI。
    const closedEvent = app.waitForEvent('close', { timeout: 30_000 })
    // 窗口销毁可能让 Playwright 的点击回执以 target closed 失败；立即吞掉，断言对象是应用真正退出。
    const click = close.click({ timeout: 10_000 }).catch(() => {})
    await closedEvent
    closed = true
    await click
  } finally {
    if (!closed) await app.close().catch(() => {})
    await rm(userData, { recursive: true, force: true })
  }
})

test('终端水印默认在右下角，200px / 8% 透明，层级低于虚影与工具条', async () => {
  test.setTimeout(180_000)
  const userData = await createUserData('cmdpower-shell-watermark-')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('ctxbar')).toBeVisible({ timeout: 20_000 })
    await waitForPortCount(page, 1)

    const layer = page.locator('.terminal-layer--active')
    const watermark = layer.getByTestId('term-watermark')
    await expect(watermark).toBeVisible()
    await expect(watermark).toHaveAttribute('aria-hidden', 'true')

    const style = await watermark.evaluate((element) => {
      const computed = getComputedStyle(element)
      return {
        position: computed.position,
        width: computed.width,
        height: computed.height,
        opacity: computed.opacity,
        pointerEvents: computed.pointerEvents,
        zIndex: Number(computed.zIndex),
      }
    })
    expect(style.position).toBe('absolute')
    expect(parseFloat(style.width)).toBeCloseTo(200, 0)
    expect(parseFloat(style.height)).toBeCloseTo(200, 0)
    expect(parseFloat(style.opacity)).toBeCloseTo(0.08, 2)
    expect(style.pointerEvents).toBe('none')
    // 低于 .hint-ghost 的 2；补全浮层为 4、工具条为 3。
    expect(style.zIndex).toBeLessThan(2)

    // 右下角：与终端区右/下缘只留内边距，且完整落在终端区内。
    const hostBox = await layer.locator('.terminal-host').boundingBox()
    const markBox = await watermark.boundingBox()
    if (!hostBox || !markBox) throw new Error('缺少终端或水印布局盒')
    const rightGap = hostBox.x + hostBox.width - (markBox.x + markBox.width)
    const bottomGap = hostBox.y + hostBox.height - (markBox.y + markBox.height)
    expect(rightGap).toBeGreaterThanOrEqual(16)
    expect(rightGap).toBeLessThanOrEqual(32)
    expect(bottomGap).toBeGreaterThanOrEqual(8)
    expect(bottomGap).toBeLessThanOrEqual(24)

    const z = await page.evaluate(() => {
      const read = (selector: string): number => {
        const node = document.querySelector(selector)
        if (!node) throw new Error(`缺少 ${selector}`)
        return Number(getComputedStyle(node).zIndex)
      }
      return {
        watermark: read('.terminal-layer--active .term-watermark'),
        ghost: read('.terminal-layer--active .hint-ghost'),
        tools: read('.terminal-layer--active .terminal-tools'),
      }
    })
    expect(z.watermark).toBeLessThan(z.ghost)
    expect(z.watermark).toBeLessThan(z.tools)

    // 多 tab：每个标签各挂一个水印，但只有活动层的水印可见（非活动层整层 visibility: hidden）。
    await page.getByTestId('rail-new').click()
    await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: '本地终端' }).click()
    await expect(page.getByRole('tab')).toHaveCount(2)
    await expect(page.getByTestId('term-watermark')).toHaveCount(2)
    await expect(page.locator('.terminal-layer--active').getByTestId('term-watermark')).toBeVisible()
    await expect(page.locator('.terminal-layer:not(.terminal-layer--active)').getByTestId('term-watermark')).toBeHidden()
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('关闭「显示终端水印」后水印消失，重启后保持关闭', async () => {
  test.setTimeout(180_000)
  const userData = await createUserData('cmdpower-shell-watermark-off-')
  const first = await launch(userData)
  try {
    const page = await first.firstWindow()
    await expect(page.getByTestId('ctxbar')).toBeVisible({ timeout: 20_000 })
    const layer = page.locator('.terminal-layer--active')
    await expect(layer.getByTestId('term-watermark')).toBeVisible()

    await page.getByRole('button', { name: '设置' }).click()
    const settings = page.getByRole('dialog', { name: '设置' })
    await expect(settings).toBeVisible()
    await settings.getByRole('tab', { name: '终端外观' }).click()
    const toggle = settings.getByLabel('显示终端水印')
    await expect(toggle).toBeChecked()
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    await settings.getByRole('button', { name: '关闭' }).click()
    await expect(layer.getByTestId('term-watermark')).toHaveCount(0)

    // 设置落盘是 IPC 异步：等 settings.json 真的写入后再关应用，避免关窗竞态。
    await expect
      .poll(
        async () => {
          try {
            const raw = JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8')) as {
              watermarkEnabled?: boolean
            }
            return raw.watermarkEnabled
          } catch {
            return undefined
          }
        },
        { timeout: 10_000 },
      )
      .toBe(false)
  } finally {
    await first.close().catch(() => {})
  }

  const saved = JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8')) as { watermarkEnabled?: boolean }
  expect(saved.watermarkEnabled).toBe(false)

  const second = await launch(userData)
  try {
    const page = await second.firstWindow()
    await expect(page.getByTestId('ctxbar')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('.terminal-layer--active').getByTestId('term-watermark')).toHaveCount(0)
    await page.getByRole('button', { name: '设置' }).click()
    const reopened = page.getByRole('dialog', { name: '设置' })
    await reopened.getByRole('tab', { name: '终端外观' }).click()
    await expect(reopened.getByLabel('显示终端水印')).not.toBeChecked()
  } finally {
    await second.close().catch(() => {})
    await rm(userData, { recursive: true, force: true })
  }
})

test('输入行高亮跟随光标行，失焦移除，alternate buffer 不显示', async () => {
  test.setTimeout(180_000)
  const userData = await createUserData('cmdpower-shell-highlight-')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await waitForPortCount(page, 1)

    const layer = page.locator('.terminal-layer--active')
    const textarea = layer.locator('.xterm-helper-textarea')
    const decorations = layer.locator('.xterm-decoration')

    // 把焦点移出终端（启动时终端可能已自动聚焦）：高亮必须移除。
    await page.getByTestId('rail-settings').focus()
    await expect(decorations).toHaveCount(0)
    await expect.poll(() => coloredCursorCells(page), { timeout: 10_000 }).toBe(0)

    // 聚焦终端：出现 1 个整行 decoration，锚在光标行。
    await textarea.focus()
    await expect(decorations).toHaveCount(1)
    await expect.poll(() => highlightAligned(page), { timeout: 10_000 }).toBe(true)
    // 深色主题整行底纹：光标行单元格铺上 #12161b。
    await expect.poll(() => coloredCursorCells(page), { timeout: 10_000 }).toBeGreaterThan(0)

    // 打开/关闭设置弹层：弹层期间焦点离开终端，高亮消失；焦点回到终端后恢复。
    await page.getByRole('button', { name: '设置' }).click()
    const settings = page.getByRole('dialog', { name: '设置' })
    await expect(settings).toBeVisible()
    await expect(decorations).toHaveCount(0)
    await settings.getByRole('button', { name: '关闭' }).click()
    await expect(settings).toHaveCount(0)
    await expect(decorations).toHaveCount(0)
    await textarea.focus()
    await expect(decorations).toHaveCount(1)

    // 输入并回车：shell 回显 + 执行产生新行（非空行数增加），高亮仍锚在当前光标行。
    const nonEmptyRows = (): Promise<number> =>
      page.evaluate(() => {
        const rows = document.querySelectorAll('.terminal-layer--active .xterm-rows > div')
        return [...rows].filter((row) => (row.textContent ?? '').trim().length > 0).length
      })
    const beforeRows = await nonEmptyRows()
    await page.keyboard.type('echo t18-highlight')
    await page.keyboard.press('Enter')
    await expect.poll(nonEmptyRows, { timeout: 15_000 }).toBeGreaterThan(beforeRows)
    await expect(activeRows(page)).toContainText('t18-highlight', { timeout: 15_000 })
    await expect.poll(() => highlightAligned(page), { timeout: 10_000 }).toBe(true)
    await expect(decorations).toHaveCount(1)

    // 失焦即移除 decoration 与底纹。
    await page.getByTestId('rail-settings').focus()
    await expect(decorations).toHaveCount(0)
    await expect.poll(() => coloredCursorCells(page), { timeout: 10_000 }).toBe(0)

    // 重新聚焦后切到 alternate buffer（vim/less 一类全屏程序）：不显示；切回 normal buffer 恢复。
    await textarea.focus()
    await expect(decorations).toHaveCount(1)
    const writeTerm = (data: string): Promise<void> =>
      page.evaluate((value) => {
        const term = (window as unknown as { __term?: { write: (data: string) => void } }).__term
        if (!term) throw new Error('__term 未暴露')
        term.write(value)
      }, data)
    await writeTerm('\x1b[?1049h')
    await expect(decorations).toHaveCount(0)
    await writeTerm('\x1b[?1049l')
    await expect(decorations).toHaveCount(1)
    await expect.poll(() => highlightAligned(page), { timeout: 10_000 }).toBe(true)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})
