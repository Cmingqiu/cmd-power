import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { startTestSshServer, type TestServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'

let server: TestServer
let userData: string

async function fillPassword(page: Page, password: string): Promise<void> {
  const dialog = page.getByRole('dialog', { name: '输入密码' })
  await expect(dialog).toBeVisible({ timeout: 10_000 })
  await dialog.getByLabel('密码').fill(password)
  await dialog.getByRole('button', { name: '连接' }).click()
}

test.beforeAll(async () => {
  userData = await mkdtemp(join(tmpdir(), 'cmdpower-errors-'))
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

test('连接失败的三种路径都有可读文案与对应错误码', async () => {
  test.setTimeout(180_000)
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

    // —— 路径一：认证失败 ——
    await page.getByRole('button', { name: '主机' }).click()
    await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: /imported-box/ }).click()
    const importedTab = page.getByTestId('tab-imported-box')
    await expect(page.getByRole('dialog', { name: '输入密码' })).toBeVisible({ timeout: 10_000 })
    // 等待输入凭据期间标签仍处于连接中：状态点是脉冲的 connecting 态。
    await expect(importedTab.locator('.dot--connecting')).toBeVisible()
    await fillPassword(page, 'wrong-password')
    const hostKeyDialog = page.getByRole('dialog', { name: '确认服务器指纹' })
    await expect(hostKeyDialog).toBeVisible({ timeout: 15_000 })
    await hostKeyDialog.getByRole('button', { name: '信任并继续' }).click()

    await expect(page.locator('[data-status="failed"]')).toBeVisible({ timeout: 20_000 })
    // 状态点四态：失败 → 珊瑚实心点。
    await expect(importedTab.locator('.dot--failed')).toBeVisible()
    await expect(page.getByTestId('session-notice')).toContainText('E_AUTH_REJECTED')
    await expect(page.getByTestId('session-notice')).toContainText('认证失败')

    // 失败后可直接重连，补正确密码即可恢复。
    await page.getByRole('button', { name: '重连' }).click()
    await fillPassword(page, 'test-password')
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    // 状态点四态：已连接 → 实心青绿点（本地标签同样如此）。
    await expect(importedTab.locator('.dot--connected')).toBeVisible()
    await expect(page.getByTestId('tab-本地终端').locator('.dot--connected')).toBeVisible()

    // —— 路径二：端口上没有 SSH 服务 ——
    await page.getByRole('button', { name: '主机' }).click()
    const hostsDialog = page.getByRole('dialog', { name: '主机管理' })
    await hostsDialog.getByLabel('名称').fill('dead-box')
    await hostsDialog.getByLabel('地址').fill('127.0.0.1')
    await hostsDialog.getByLabel('端口').fill('1')
    await hostsDialog.getByLabel('用户').fill('tester')
    await hostsDialog.getByLabel('密码', { exact: true }).fill('test-password')
    await hostsDialog.getByRole('button', { name: '添加主机' }).click()
    await hostsDialog.getByRole('button', { name: /dead-box/ }).click()

    await expect(page.locator('[data-status="failed"]')).toBeVisible({ timeout: 20_000 })
    // 端口拒绝同样落到失败态状态点。
    await expect(page.getByTestId('tab-dead-box').locator('.dot--failed')).toBeVisible()
    const failureText = await page.getByTestId('session-notice').innerText()
    expect(failureText).toMatch(/E_PORT_REFUSED|E_UNREACHABLE/)
    expect(failureText).toMatch(/端口被拒绝|无法连接/)

    await page.getByRole('button', { name: '关闭 dead-box' }).click()
    // 启动时的本地标签仍在，关掉这台主机后剩两个标签。
    await expect(page.getByRole('tab')).toHaveCount(2)

    // —— 路径三：连接意外中断后可重连，历史输出保留 ——
    server.dropConnections()
    await expect(page.locator('[data-status="closed"]')).toBeVisible({ timeout: 20_000 })
    // 状态点四态：已断开 → 空心环。
    await expect(importedTab.locator('.dot--closed')).toBeVisible()
    await expect(page.getByTestId('session-notice')).toContainText('已断开')

    await page.getByRole('button', { name: '重连' }).click()
    await fillPassword(page, 'test-password')
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await expect(importedTab.locator('.dot--connected')).toBeVisible()

    // 原标签内的历史输出仍在：断开提示与之前的会话内容都没有被清掉。
    const after = await page.locator('.terminal-layer--active .xterm-rows').innerText()
    expect(after).toContain('会话已关闭')
  } finally {
    await app.close()
  }
})
