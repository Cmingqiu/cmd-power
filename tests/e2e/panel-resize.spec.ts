import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { startTestSshServer, type TestServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'

let server: TestServer
let userData: string

function activePanel(page: Page) {
  return page.locator('.file-pane__host:not([aria-hidden="true"])')
}

function splitter(page: Page) {
  return page.getByRole('separator', { name: '调整文件面板宽度' })
}

async function panelWidth(page: Page): Promise<number> {
  // 量 aside 的 border-box：这与 grid 里写进设置的那一列宽度一致（__host 会少 1px 左边框）。
  const box = await page.getByRole('complementary', { name: '远程文件' }).boundingBox()
  return box?.width ?? 0
}

function termCols(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __termSize?: { cols: number } }).__termSize?.cols ?? 0)
}

function windowWidth(page: Page): Promise<number> {
  return page.evaluate(() => window.innerWidth)
}

/** 设置经 IPC 异步写盘：读文件时可能还没落盘，用轮询等它出现。 */
async function savedPanelWidth(): Promise<number> {
  try {
    const raw = JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8')) as { filePanelWidth?: number }
    return raw.filePanelWidth ?? 0
  } catch {
    return 0
  }
}

async function launch(): Promise<ElectronApplication> {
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

async function connect(page: Page): Promise<void> {
  await page.getByRole('button', { name: '主机' }).click()
  await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: /imported-box/ }).click()
  const passwordDialog = page.getByRole('dialog', { name: '输入密码' })
  await expect(passwordDialog).toBeVisible({ timeout: 10_000 })
  await passwordDialog.getByLabel('密码').fill('test-password')
  await passwordDialog.getByRole('button', { name: '连接' }).click()
  const hostKeyDialog = page.getByRole('dialog', { name: '确认服务器指纹' })
  const promptVisible = await hostKeyDialog
    .waitFor({ state: 'visible', timeout: 8_000 })
    .then(() => true)
    .catch(() => false)
  if (promptVisible) await hostKeyDialog.getByRole('button', { name: '信任并继续' }).click()
  await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
}

/** 第一段：无 SSH 标签 → 连接 → 三列布局 → 拖动变宽 → 返回拖动后的面板宽度。 */
async function resizeSession(): Promise<number> {
  const app = await launch()
  try {
    const page = await app.firstWindow()
    await expect(page.getByRole('complementary', { name: '远程文件' })).toHaveCount(0)
    await expect(splitter(page)).toHaveCount(0)

    await connect(page)
    await expect(activePanel(page)).toBeVisible({ timeout: 15_000 })
    const separator = splitter(page)
    await expect(separator).toBeVisible()
    await expect(separator).toHaveAttribute('aria-orientation', 'vertical')
    await expect(separator).toHaveAttribute('aria-valuemin', '220')

    // 三列布局：终端 | 分隔条 | 面板宽度。
    const columns = await page
      .locator('main.workspace')
      .evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' '))
    expect(columns).toHaveLength(3)

    await expect.poll(() => termCols(page), { timeout: 15_000 }).toBeGreaterThan(0)
    const initialWidth = await panelWidth(page)
    const initialCols = await termCols(page)

    // —— 拖动：向左拉 120px，面板变宽、终端变窄，松手写设置 ——
    const handle = await separator.boundingBox()
    if (!handle) throw new Error('分隔条没有 boundingBox')
    const startX = Math.round(handle.x + handle.width / 2)
    const y = Math.round(handle.y + handle.height / 2)
    await page.mouse.move(startX, y)
    await page.mouse.down()
    await page.mouse.move(startX - 120, y, { steps: 8 })
    await page.mouse.up()

    await expect.poll(() => panelWidth(page), { timeout: 10_000 }).toBeGreaterThan(initialWidth + 80)
    await expect.poll(() => termCols(page), { timeout: 10_000 }).toBeLessThan(initialCols)
    const widened = Math.round(await panelWidth(page))
    await expect(separator).toHaveAttribute('aria-valuenow', String(widened))
    // 关应用前先等设置落盘，否则 close 可能把还没写完的 IPC 一起带走（持久化断言会假失败）。
    await expect.poll(savedPanelWidth, { timeout: 10_000 }).toBe(widened)
    return widened
  } finally {
    await app.close()
  }
}

test.beforeAll(async () => {
  userData = await mkdtemp(join(tmpdir(), 'cmdpower-panel-resize-'))
  server = await startTestSshServer({ sftp: new VirtualFs({ '/etc': 'dir', '/var': 'dir' }) })
  await mkdir(join(userData, '.ssh'), { recursive: true })
  await writeFile(
    join(userData, '.ssh', 'config'),
    ['Host imported-box', '  HostName 127.0.0.1', `  Port ${server.port}`, '  User tester', ''].join('\n'),
    'utf8',
  )
})

test.afterAll(async () => {
  await server.close()
  await rm(userData, { recursive: true, force: true })
})

test('拖动分隔条改面板宽度并持久化，键盘与双击复位；无 SSH 标签时面板与分隔条不渲染', async () => {
  test.setTimeout(240_000)

  const widened = await resizeSession()

  // —— 宽度已落盘：先看 settings.json，再用同一 userData 重启复验 ——
  const saved = await savedPanelWidth()
  expect(saved).toBe(widened)

  const app = await launch()
  try {
    const page = await app.firstWindow()
    await connect(page)
    await expect(activePanel(page)).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => panelWidth(page), { timeout: 10_000 }).toBeGreaterThan(widened - 2)

    const separator = splitter(page)
    const maxWidth = Math.min(1200, Math.floor((await windowWidth(page)) * 0.6))
    await expect(separator).toHaveAttribute('aria-valuemax', String(maxWidth))

    // —— 键盘：方向键每次 ±16 ——
    await separator.focus()
    await expect(separator).toBeFocused()
    const beforeLeft = await panelWidth(page)
    await page.keyboard.press('ArrowLeft')
    await expect.poll(() => panelWidth(page), { timeout: 10_000 }).toBeGreaterThan(beforeLeft + 8)
    const afterLeft = await panelWidth(page)
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => panelWidth(page), { timeout: 10_000 }).toBeLessThan(afterLeft - 8)

    // —— 双击复位 300 ——
    await separator.dblclick()
    await expect.poll(async () => Math.round(await panelWidth(page)), { timeout: 10_000 }).toBe(300)
    await expect(separator).toHaveAttribute('aria-valuenow', '300')
  } finally {
    await app.close()
  }
})
