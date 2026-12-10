import { mkdtemp, rm } from 'node:fs/promises'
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
