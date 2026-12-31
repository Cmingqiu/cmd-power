import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { startTestSshServer, type TestServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'
import { chooseOption } from '../helpers/select'

let server: TestServer
let userData: string

function activeRows(page: Page) {
  return page.locator('.terminal-layer--active .xterm-rows')
}

async function sendToPort(page: Page, index: number, text: string): Promise<void> {
  await page.evaluate(
    ({ portIndex, value }) => {
      const ports = (window as unknown as { __termPorts?: MessagePort[] }).__termPorts
      const port = ports?.[portIndex]
      if (!port) throw new Error(`端口 ${portIndex} 尚未就绪`)
      port.postMessage({ t: 'input', data: new TextEncoder().encode(value).buffer })
    },
    { portIndex: index, value: text },
  )
}

/** 记录所有发往端口的 input 文本，用于数「一次粘贴发了几遍」。 */
async function recordInputs(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __sentInputs?: string[] }
    w.__sentInputs = []
    const original = MessagePort.prototype.postMessage
    MessagePort.prototype.postMessage = function (message: unknown, ...rest: unknown[]) {
      const typed = message as { t?: string; data?: ArrayBuffer }
      if (typed?.t === 'input' && typed.data) w.__sentInputs?.push(new TextDecoder().decode(typed.data))
      return (original as (...args: unknown[]) => void).call(this, message, ...rest)
    }
  })
}

async function sentInputs(page: Page): Promise<string[]> {
  return await page.evaluate(() => (window as unknown as { __sentInputs?: string[] }).__sentInputs ?? [])
}

/** 终端缓冲区里 needle 出现的次数：用户看得见的重复就体现在这里。 */
async function countInBuffer(page: Page, needle: string): Promise<number> {
  return await page.evaluate((text) => {
    const term = (
      window as unknown as {
        __term?: {
          buffer: {
            active: { length: number; getLine: (index: number) => { translateToString: (trim?: boolean) => string } | undefined }
          }
        }
      }
    ).__term
    const active = term?.buffer.active
    if (!active) return -1
    let count = 0
    for (let index = 0; index < active.length; index += 1) {
      const line = active.getLine(index)?.translateToString(false) ?? ''
      count += line.split(text).length - 1
    }
    return count
  }, needle)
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

/** 自动化会话里系统剪贴板可能不可用（例如没有交互式桌面），先探测再决定是否跳过。 */
async function clipboardWorks(app: ElectronApplication): Promise<boolean> {
  return await app.evaluate(async ({ clipboard }) => {
    await clipboard.writeText('cmdpower-clipboard-probe')
    await new Promise((resolve) => setTimeout(resolve, 100))
    return (await clipboard.readText()) === 'cmdpower-clipboard-probe'
  })
}

test.beforeAll(async () => {
  userData = await mkdtemp(join(tmpdir(), 'cmdpower-terminal-'))
  server = await startTestSshServer({ sftp: new VirtualFs({ '/etc': 'dir' }) })
  await mkdir(join(userData, '.ssh'), { recursive: true })
  await writeFile(
    join(userData, '.ssh', 'config'),
    ['Host imported-box', '  HostName 127.0.0.1', `  Port ${server.port}`, '  User tester', ''].join('\n'),
    'utf8',
  )
})

// 会话恢复会把上一个用例的标签带进下一次启动；本文件只测终端本身，每个用例都从全新的本地终端开始。
test.beforeEach(async () => {
  await rm(join(userData, 'sessions.json'), { force: true })
})

test.afterAll(async () => {
  await server.close()
  await rm(userData, { recursive: true, force: true })
})

test('中文经 MessagePort/UTF-8 完整显示', async () => {
  test.setTimeout(120_000)
  const app = await launch()
  try {
    const page = await app.firstWindow()
    await connect(page)
    // 启动即有本地标签，端口按接入顺序排列：0=本地，1=这条 SSH 会话。
    await sendToPort(page, 1, '中文测试\n')
    await expect(activeRows(page)).toContainText('中文测试', { timeout: 10_000 })
  } finally {
    await app.close()
  }
})

test('Ctrl+C 双义与 Ctrl+V 粘贴', async () => {
  test.setTimeout(120_000)
  const app = await launch()
  try {
    const page = await app.firstWindow()
    await connect(page)

    const available = await clipboardWorks(app)
    if (!available) {
      test.info().annotations.push({
        type: 'note',
        description: '当前自动化环境没有可用的系统剪贴板：跳过粘贴与复制内容断言，仅验证 Ctrl+C 的中断语义',
      })
    } else {
      // —— Ctrl+V：主进程写剪贴板 → 应用内粘贴路径 → 远端回显 ——
      await recordInputs(page)
      await app.evaluate(async ({ clipboard }) => {
        await clipboard.writeText('paste-from-clipboard')
      })
      await page.locator('.terminal-layer--active .xterm-helper-textarea').focus()
      await page.keyboard.press('Control+v')
      await expect(activeRows(page)).toContainText('paste-from-clipboard', { timeout: 10_000 })
      // 粘贴只能发一遍：浏览器原生 paste 交给 xterm 发一次，自定义 Ctrl+V 通道再发一次，就会重复。
      await page.waitForTimeout(500)
      expect((await sentInputs(page)).filter((text) => text === 'paste-from-clipboard')).toHaveLength(1)
      expect(await countInBuffer(page, 'paste-from-clipboard')).toBe(1)
    }

    // —— Ctrl+C 双义（不依赖剪贴板内容）：有选中 = 不向远端发中断；无选中 = 发中断 ——
    const selected = await page.evaluate(() => {
      const term = (window as unknown as { __term?: { selectAll: () => void; hasSelection: () => boolean } }).__term
      if (!term) return false
      term.selectAll()
      return term.hasSelection()
    })
    expect(selected).toBe(true)

    await page.locator('.terminal-layer--active .xterm-helper-textarea').focus()
    await page.keyboard.press('Control+c')
    if (available) {
      const copied = await app.evaluate(async ({ clipboard }) => await clipboard.readText())
      expect(copied).toContain('paste-from-clipboard')
    }
    expect(server.stats().interrupts).toBe(0)

    await page.evaluate(() => {
      const term = (window as unknown as { __term?: { clearSelection: () => void } }).__term
      term?.clearSelection()
    })
    await page.keyboard.press('Control+c')
    await expect.poll(() => server.stats().interrupts, { timeout: 10_000 }).toBeGreaterThan(0)
  } finally {
    await app.close()
  }
})

test('终端主题：语义 ANSI 色、青绿光标与搜索期选区覆盖', async () => {
  test.setTimeout(120_000)
  const app = await launch()
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })

    const readTheme = (): Promise<Record<string, string | undefined>> =>
      page.evaluate(() => {
        const term = (window as unknown as { __term?: { options: { theme: Record<string, string | undefined> } } })
          .__term
        return term?.options.theme ?? {}
      })

    const ANSI_KEYS = [
      'black',
      'red',
      'green',
      'yellow',
      'blue',
      'magenta',
      'cyan',
      'white',
      'brightBlack',
      'brightRed',
      'brightGreen',
      'brightYellow',
      'brightBlue',
      'brightMagenta',
      'brightCyan',
      'brightWhite',
    ] as const

    // —— 深色默认主题：red/green/yellow 与界面语义令牌同值，光标为青绿 ——
    await expect.poll(async () => (await readTheme()).background, { timeout: 10_000 }).toBe('#0b0f14')
    const dark = await readTheme()
    expect(dark.red).toBe('#e2837a')
    expect(dark.green).toBe('#6fcf9f')
    expect(dark.yellow).toBe('#ddb16e')
    expect(dark.cursor).toBe('#3fbf9a')
    for (const key of ANSI_KEYS) expect(dark[key], key).toMatch(/^#[0-9a-f]{6}$/i)

    // —— 搜索期：只覆盖选区色，色板/光标/背景保持不变 ——
    await page.locator('.terminal-layer--active .xterm-helper-textarea').focus()
    await page.keyboard.press('Control+f')
    const searchInput = page.getByRole('textbox', { name: '搜索缓冲区' })
    await expect(searchInput).toBeVisible()
    await searchInput.fill('needle')
    await expect.poll(async () => (await readTheme()).selectionBackground, { timeout: 10_000 }).toBe('#ffd400')
    const searching = await readTheme()
    expect(searching.selectionForeground).toBe('#111318')
    expect(searching.red).toBe('#e2837a')
    expect(searching.green).toBe('#6fcf9f')
    expect(searching.yellow).toBe('#ddb16e')
    expect(searching.cursor).toBe('#3fbf9a')
    expect(searching.background).toBe('#0b0f14')
    await searchInput.fill('')
    await expect
      .poll(async () => (await readTheme()).selectionBackground, { timeout: 10_000 })
      .toBe(dark.selectionBackground)
    expect((await readTheme()).red).toBe('#e2837a')

    // —— 浅色应用主题热生效：语义三色取浅色界面令牌，光标深青绿，背景变浅 ——
    await page.getByRole('button', { name: '设置' }).click()
    const dialog = page.getByRole('dialog', { name: '设置' })
    await dialog.getByRole('tab', { name: '外观' }).click()
    await chooseOption(page, dialog.getByLabel('应用主题'), '浅色')
    await expect.poll(async () => (await readTheme()).background, { timeout: 10_000 }).toBe('#f7f8fa')
    const light = await readTheme()
    expect(light.red).toBe('#a84237')
    expect(light.green).toBe('#166f50')
    expect(light.yellow).toBe('#825410')
    expect(light.cursor).toBe('#14735f')
    for (const key of ANSI_KEYS) expect(light[key], key).toMatch(/^#[0-9a-f]{6}$/i)
    // 恢复深色，避免共享 userData 影响后续运行。
    await chooseOption(page, dialog.getByLabel('应用主题'), '深色')
    await expect.poll(async () => (await readTheme()).background, { timeout: 10_000 }).toBe('#0b0f14')
    await dialog.getByRole('button', { name: '关闭' }).click()
    await expect(dialog).toHaveCount(0)
  } finally {
    await app.close()
  }
})
