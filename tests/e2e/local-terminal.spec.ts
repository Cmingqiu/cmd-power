import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { startTestSshServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'

/** 每个用例独立数据目录：本地 shell 设置会在用例间持久化，不能互相污染。 */
async function launchApp(): Promise<{ app: ElectronApplication; userData: string }> {
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-local-'))
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      USERPROFILE: userData,
      HOME: userData,
    },
  })
  return { app, userData }
}

function activeRows(page: Page) {
  return page.locator('.terminal-layer--active .xterm-rows')
}

/** 端口按挂载顺序累积；「重开」或新标签会追加新端口，所以总是驱动最新的那个。 */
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

/** 主机对话框里的「本地终端」入口。 */
async function openLocalTabFromHostsDialog(page: Page): Promise<void> {
  await page.getByRole('button', { name: '主机' }).click()
  await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: '本地终端' }).click()
}

/** 设置写盘是异步的；等 settings.json 真落盘再新开标签，避免读到旧值。 */
async function waitForSetting(userData: string, key: string, value: string): Promise<void> {
  await expect
    .poll(
      async () => {
        try {
          const raw = JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8')) as Record<string, unknown>
          return raw[key]
        } catch {
          return undefined
        }
      },
      { timeout: 10_000 },
    )
    .toBe(value)
}

/** 当前活动的文件面板：同一时间只应有一个可访问的实例。 */
function activePanel(page: Page) {
  return page.locator('[data-testid="files-pane"][aria-hidden="false"]')
}

/** 连上一台导入主机（补密码 + 首次信任指纹）。 */
async function connectImportedHost(page: Page): Promise<void> {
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

test('启动即有本地终端：能执行命令、显示本机文件面板，可再开一个并切换 shell', async () => {
  test.setTimeout(180_000)
  const { app, userData } = await launchApp()
  try {
    const page = await app.firstWindow()

    // —— 启动自动开一个本地标签并连上真 PTY ——
    const localTab = page.getByRole('tab', { name: '本地终端', exact: true })
    await expect(localTab).toBeVisible({ timeout: 20_000 })
    // 本地标签没有主机地址，tooltip 不能出现伪主机的 @localhost:0
    await expect(localTab).not.toHaveAttribute('title', /@localhost/)
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    // 本地标签显示本机目录面板（P2：数据源按会话来源切换），不再整块隐藏。
    const localPanel = page.locator('[data-testid="files-pane"][aria-hidden="false"]')
    await expect(localPanel).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('complementary', { name: '本地文件' })).toHaveCount(1)
    await expect(page.getByRole('complementary', { name: '远程文件' })).toHaveCount(0)

    // —— 数据面：命令进 PTY，回显与输出回到 xterm ——
    await waitForPortCount(page, 1)
    await sendToLatestPort(page, 'echo local-marker\r')
    await expect(activeRows(page)).toContainText('local-marker', { timeout: 15_000 })

    // —— 主机对话框里再开一个本地标签 ——
    await openLocalTabFromHostsDialog(page)
    await expect(page.getByRole('tab')).toHaveCount(2)
    await expect(page.getByRole('tab', { name: '本地终端 (2)', exact: true })).toBeVisible()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })

    // —— 设置里指定 cmd.exe 后，新开的本地标签状态栏显示实际 shell 名 ——
    await page.getByRole('button', { name: '设置' }).click()
    const settingsDialog = page.getByRole('dialog', { name: '设置' })
    await settingsDialog.getByRole('tab', { name: '本地终端' }).click()
    await expect(settingsDialog.getByRole('heading', { name: '本地终端' })).toBeVisible()
    await settingsDialog.getByLabel('本地 shell 路径').fill('cmd.exe')
    await waitForSetting(userData, 'localShell', 'cmd.exe')
    await settingsDialog.getByRole('button', { name: '关闭' }).click()

    await openLocalTabFromHostsDialog(page)
    await expect(page.getByRole('tab')).toHaveCount(3)
    // 连接状态文案只保留四态；实际 shell 名在会话行的 tooltip 上（标题栏已移除）。
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('tab-本地终端 (3)')).toHaveAttribute('title', /· cmd$/, { timeout: 20_000 })
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('切到本地标签再切回 SSH：面板展开态与暂停跟随都保留', async () => {
  test.setTimeout(180_000)
  const server = await startTestSshServer({
    sftp: new VirtualFs({ '/etc': 'dir', '/etc/motd': 'hello\n' }),
  })
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-local-'))
  try {
    await mkdir(join(userData, '.ssh'), { recursive: true })
    await writeFile(
      join(userData, '.ssh', 'config'),
      ['Host imported-box', '  HostName 127.0.0.1', `  Port ${server.port}`, '  User tester', ''].join('\n'),
      'utf8',
    )
    const app = await electron.launch({
      args: ['.'],
      env: {
        ...process.env,
        CMDPOWER_USER_DATA: userData,
        CMDPOWER_NO_WEBGL: '1',
        USERPROFILE: userData,
        HOME: userData,
      },
    })
    try {
      const page = await app.firstWindow()
      await connectImportedHost(page)

      // 手动展开 /etc 即接管面板并暂停跟随，这是切标签后要保留的浏览状态。
      await activePanel(page).getByTestId('tree-row-/etc').click()
      await expect(page.getByText('已暂停跟随')).toBeVisible()
      await expect(activePanel(page).getByTestId('tree-row-/etc/motd')).toBeVisible()

      // 记录当前面板宽度：切走再切回时必须恢复（用户故事 18）。
      const widthBefore = await page
        .getByRole('complementary', { name: '远程文件' })
        .evaluate((element) => element.getBoundingClientRect().width)

      // 切到本地标签：面板换成该会话的本机目录（不再整块隐藏），远端那一份转入隐藏。
      await openLocalTabFromHostsDialog(page)
      await expect(page.getByRole('tab')).toHaveCount(3)
      await expect(page.getByRole('complementary', { name: '本地文件' })).toHaveCount(1)
      await expect(page.getByRole('complementary', { name: '远程文件' })).toHaveCount(0)

      // 切回 SSH 标签：面板宽度、展开链与暂停跟随都还在，不用重新点开。
      await page.getByRole('tab', { name: /imported-box$/ }).click()
      await expect(page.getByText('已暂停跟随')).toBeVisible({ timeout: 10_000 })
      await expect(activePanel(page).getByTestId('tree-row-/etc/motd')).toBeVisible()
      const widthAfter = await page
        .getByRole('complementary', { name: '远程文件' })
        .evaluate((element) => element.getBoundingClientRect().width)
      expect(Math.abs(widthAfter - widthBefore)).toBeLessThanOrEqual(1)
    } finally {
      await app.close()
    }
  } finally {
    await server.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('本地 shell 退出后标签与内容保留，顶部提示条「重开」能再起 shell', async () => {
  test.setTimeout(180_000)
  const { app, userData } = await launchApp()
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await waitForPortCount(page, 1)

    await sendToLatestPort(page, 'echo before-exit-marker\r')
    await expect(activeRows(page)).toContainText('before-exit-marker', { timeout: 15_000 })

    // —— 退出 shell：状态变为已断开，标签还在缓冲还在，动作文案是「重开」 ——
    await sendToLatestPort(page, 'exit\r')
    await expect(page.locator('[data-status="closed"]')).toBeVisible({ timeout: 15_000 })
    // 应用提示带小型状态符号 ⚠（语义色由终端主题的 yellow 提供），保留「进程已退出」文案。
    await expect(activeRows(page)).toContainText('⚠ 进程已退出', { timeout: 15_000 })
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible()
    await expect(activeRows(page)).toContainText('before-exit-marker')
    await expect(page.getByRole('button', { name: '重开' })).toBeVisible()

    // —— 重开：重新 spawn 一个本地 shell，命令照常可用 ——
    await page.getByRole('button', { name: '重开' }).click()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await waitForPortCount(page, 2)
    await sendToLatestPort(page, 'echo after-reopen-marker\r')
    await expect(activeRows(page)).toContainText('after-reopen-marker', { timeout: 15_000 })
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('本地 cmd 终端聚焦后首行输入即出补全浮层（focus 报告不破坏回显对齐）', async () => {
  test.setTimeout(180_000)
  // 预置：用 cmd.exe 避开 PowerShell PSReadLine 的行内预测文本（它属于既有降级），
  // 两个同前缀片段用来触发多候选浮层。
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-local-hints-'))
  await writeFile(
    join(userData, 'settings.json'),
    JSON.stringify({ localShell: 'cmd.exe', snippets: ['git commit', 'git checkout'] }),
    'utf8',
  )
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      USERPROFILE: userData,
      HOME: userData,
    },
  })
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await waitForPortCount(page, 1)
    // 等 cmd 横幅与提示符稳定再输入，避免把启动输出当键入回显。
    await expect(activeRows(page)).toContainText('>', { timeout: 15_000 })

    await page.locator('.terminal-layer--active .xterm-helper-textarea').focus()
    // 关键：不先按 Enter，聚焦后首行直接输入就应出提示。
    // 本地 shell 的 focus reporting 会经 xterm onData 送来 ESC[I；修前它把回显模型打成 unknown。
    await page.keyboard.type('git c')

    const layer = page.locator('.terminal-layer--active')
    const popover = layer.getByTestId('completion-popover')
    await expect(popover).toBeVisible({ timeout: 10_000 })
    await expect(layer.getByTestId('completion-item-0')).toContainText('git commit')
    await expect(layer.getByTestId('completion-item-1')).toContainText('git checkout')
    await page.keyboard.press('Escape')
    await expect(popover).toBeHidden()
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})
