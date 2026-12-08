import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'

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

test('启动即有本地终端：能执行命令、不显示文件面板，可再开一个并切换 shell', async () => {
  test.setTimeout(180_000)
  const { app, userData } = await launchApp()
  try {
    const page = await app.firstWindow()

    // —— 启动自动开一个本地标签并连上真 PTY ——
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    // 本地标签没有远端目录，文件面板整块（含分隔条）不渲染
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
    await expect(settingsDialog.getByRole('heading', { name: '本地终端' })).toBeVisible()
    await settingsDialog.getByLabel('本地 shell 路径').fill('cmd.exe')
    await waitForSetting(userData, 'localShell', 'cmd.exe')
    await settingsDialog.getByRole('button', { name: '关闭' }).click()

    await openLocalTabFromHostsDialog(page)
    await expect(page.getByRole('tab')).toHaveCount(3)
    await expect(page.locator('[data-status="connected"]')).toContainText('cmd', { timeout: 20_000 })
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('本地 shell 退出后标签与内容保留，标题栏「重开」能再起 shell', async () => {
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
