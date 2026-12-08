import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { startTestSshServer, type TestServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'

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
      await app.evaluate(async ({ clipboard }) => {
        await clipboard.writeText('paste-from-clipboard')
      })
      await page.locator('.terminal-layer--active .xterm-helper-textarea').focus()
      await page.keyboard.press('Control+v')
      await expect(activeRows(page)).toContainText('paste-from-clipboard', { timeout: 10_000 })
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
