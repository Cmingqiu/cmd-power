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
    expect(await ctxbar.locator('button, input, [role="tab"], [role="tablist"], [role="search"]').count()).toBe(0)
    await expect(page.getByTestId('ctxbar-branch')).toHaveCount(0)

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
