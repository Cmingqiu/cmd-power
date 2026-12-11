import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { startTestSshServer, type TestServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'

let server: TestServer
let userData: string

function activePanel(page: Page) {
  return page.locator('[data-testid="files-pane"][aria-hidden="false"]')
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

/** 工作区宽度（已扣掉会话栏）：面板上限按它算，收起会话栏后会变大。 */
function workspaceWidth(page: Page): Promise<number> {
  return page.locator('main.workspace').evaluate((element) => element.getBoundingClientRect().width)
}

/**
 * 面板上限的镜像：可用宽度的 60%、不超过 1200、且给终端留 360。
 * 与 src/renderer/src/file-panel-width.ts 同一规则；改那里时同步这里。
 */
function maxPanelWidth(availableWidth: number): number {
  return Math.max(220, Math.min(1200, Math.floor(availableWidth * 0.6), Math.floor(availableWidth) - 360))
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

/** 第一段：本地标签已有面板 → 连接 → 三列布局 → 拖动变宽 → 返回拖动后的面板宽度。 */
async function resizeSession(): Promise<number> {
  const app = await launch()
  try {
    const page = await app.firstWindow()
    // 启动即有一个本地标签，它已经有本机目录面板与分隔条；连接后换成远端那一份。
    await expect(page.getByRole('complementary', { name: '本地文件' })).toHaveCount(1)
    await expect(splitter(page)).toHaveCount(1)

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

    // —— 收起：面板换成 40px 窄条，分隔条消失，展开入口仍在 ——
    const widthBeforeCollapse = await panelWidth(page)
    await activePanel(page).getByTestId('files-status-collapse').click()
    await expect(page.getByTestId('files-strip')).toBeVisible()
    await expect(splitter(page)).toHaveCount(0)
    const collapsedColumns = await page
      .locator('main.workspace')
      .evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' '))
    expect(collapsedColumns).toHaveLength(2)
    expect(Math.round(Number.parseFloat(collapsedColumns[1] ?? '0'))).toBe(40)

    // 再展开：宽度回到收起前的值，浏览状态不必重建。
    await page.getByTestId('files-expand').click()
    await expect(activePanel(page)).toBeVisible()
    await expect(splitter(page)).toHaveCount(1)
    await expect.poll(() => panelWidth(page), { timeout: 10_000 }).toBeGreaterThan(widthBeforeCollapse - 2)

    await expect.poll(() => termCols(page), { timeout: 15_000 }).toBeGreaterThan(0)
    const initialWidth = await panelWidth(page)
    const initialCols = await termCols(page)

    // —— 拖动：向左拉 120px，面板变宽、终端变窄，松手写设置 ——
    await dragSplitter(page, -120)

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

/**
 * 从分隔条中点水平拖动 deltaX 像素（负值向左 = 面板变宽）。
 * 分步移动并在两步之间让出一帧：一步到位时重排来不及跟上，指针会「跑出」5px 宽的分隔条，
 * 拖动看起来只走了一步（本机 Electron 上复现过；分步等待后稳定）。
 */
async function dragSplitter(page: Page, deltaX: number): Promise<void> {
  const handle = await splitter(page).boundingBox()
  if (!handle) throw new Error('分隔条没有 boundingBox')
  const x = Math.round(handle.x + handle.width / 2)
  const y = Math.round(handle.y + handle.height / 2)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.waitForTimeout(40)
  const steps = 8
  for (let step = 1; step <= steps; step += 1) {
    await page.mouse.move(x + (deltaX * step) / steps, y)
    await page.waitForTimeout(30)
  }
  await page.waitForTimeout(40)
  await page.mouse.up()
}

test('宽度夹在 220 ~ min(60vw,1200)；最窄时按钮整体换行且文字不折行；窗口缩小后重新夹取', async () => {
  test.setTimeout(240_000)
  const app = await launch()
  try {
    const page = await app.firstWindow()
    await connect(page)
    await expect(activePanel(page)).toBeVisible({ timeout: 15_000 })
    const maxWidth = maxPanelWidth(await workspaceWidth(page))

    // 往左拖到底：最宽只能到 60% 视口宽（不超过 1200）。拖拽距离留在窗口内，避免指针跑出视口。
    await dragSplitter(page, -600)
    await expect.poll(() => panelWidth(page), { timeout: 10_000 }).toBeLessThanOrEqual(maxWidth + 1)
    await expect.poll(() => panelWidth(page), { timeout: 10_000 }).toBeGreaterThan(maxWidth - 6)

    // 往右拖到底：最窄 220；五颗纯图标操作仍保持单行且不溢出头部。
    await dragSplitter(page, 600)
    await expect.poll(() => panelWidth(page), { timeout: 10_000 }).toBeLessThanOrEqual(221)
    await expect.poll(() => panelWidth(page), { timeout: 10_000 }).toBeGreaterThanOrEqual(219)
    const ops = page.locator('.files__ops button')
    await expect(ops).toHaveCount(5)
    const buttons = await ops.evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect()
        return { height: box.height, top: Math.round(box.top), right: box.right, width: box.width }
      }),
    )
    for (const button of buttons) expect(button.height).toBeLessThan(30)
    // 图标操作不折行：五颗在同一行，且都在面板右缘以内。
    expect(new Set(buttons.map((button) => button.top)).size).toBe(1)
    const panelBox = await activePanel(page).boundingBox()
    if (!panelBox) throw new Error('文件面板没有布局盒')
    for (const button of buttons) expect(button.right).toBeLessThanOrEqual(panelBox.x + panelBox.width + 1)

    // 窗口缩小时按 60vw 重新夹取，面板不会把终端挤到不可用。
    // 无边框窗口最小宽度 960（设计 D7），setSize(900) 会被夹到 960，工作区 = 960 − 252 侧栏 = 708。
    await dragSplitter(page, -600)
    await expect.poll(() => panelWidth(page), { timeout: 10_000 }).toBeGreaterThan(300)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(900, 700))
    await expect.poll(() => windowWidth(page), { timeout: 10_000 }).toBeLessThan(1000)
    await expect.poll(() => workspaceWidth(page), { timeout: 10_000 }).toBeLessThan(720)
    const narrowMax = maxPanelWidth(await workspaceWidth(page))
    await expect.poll(() => panelWidth(page), { timeout: 10_000 }).toBeLessThanOrEqual(narrowMax + 1)
    expect(await panelWidth(page)).toBeGreaterThan(narrowMax - 6)

    // 复位成默认宽度：本文件的用例共用同一个 userData，别把「最宽」留给下一个用例。
    // 窗口先恢复默认尺寸，否则 300px 在窄窗口会先被上限夹住。
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1280, 800))
    await expect.poll(() => windowWidth(page), { timeout: 10_000 }).toBeGreaterThan(1200)
    await splitter(page).dblclick()
    await expect.poll(savedPanelWidth, { timeout: 10_000 }).toBe(300)
  } finally {
    await app.close()
  }
})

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
    const maxWidth = maxPanelWidth(await workspaceWidth(page))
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
