import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { startTestSshServer, type TestServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'

let server: TestServer
let userData: string

test.beforeAll(async () => {
  userData = await mkdtemp(join(tmpdir(), 'cmdpower-tabs-'))
  server = await startTestSshServer({
    sftp: new VirtualFs({ '/etc': 'dir', '/var': 'dir' }),
  })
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

/** 直接往指定标签的数据面端口写输入，避免依赖键盘焦点。 */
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

function activeRows(page: Page) {
  return page.locator('.terminal-layer--active .xterm-rows')
}

test('多标签：各自独立、关闭一个不影响其它、同主机共享一条连接', async () => {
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
  const page = await app.firstWindow()

  // —— 标签一：导入主机，补密码 + 首次信任指纹 ——
  await page.getByRole('button', { name: '主机' }).click()
  const hostsDialog = page.getByRole('dialog', { name: '主机管理' })
  await expect(hostsDialog.getByLabel('分组')).toHaveValue('')
  await hostsDialog.getByRole('button', { name: /imported-box/ }).click()

  const passwordDialog = page.getByRole('dialog', { name: '输入密码' })
  await expect(passwordDialog).toBeVisible({ timeout: 10_000 })
  await passwordDialog.getByLabel('密码').fill('test-password')
  await passwordDialog.getByRole('button', { name: '连接' }).click()

  const hostKeyDialog = page.getByRole('dialog', { name: '确认服务器指纹' })
  await expect(hostKeyDialog).toBeVisible({ timeout: 15_000 })
  await hostKeyDialog.getByRole('button', { name: '信任并继续' }).click()
  await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })

  // 未填写分组时 SSH 会话归入固定 SSH 分组，而不是按主机名建组。
  const sshGroup = page.locator('.group').filter({ has: page.getByTestId('group-SSH') })
  await expect(sshGroup.getByTestId('tab-imported-box')).toBeVisible()
  await expect(page.getByTestId('group-imported-box')).toHaveCount(0)

  const firstPanelHost = await page
    .locator('.file-pane__host[aria-hidden="false"]')
    .getAttribute('data-host-id')

  // —— 应用内自建主机（记住密码），后续标签都走它 ——
  await page.getByRole('button', { name: '主机' }).click()
  await hostsDialog.getByLabel('名称').fill('manual-box')
  await hostsDialog.getByLabel('地址').fill('127.0.0.1')
  await hostsDialog.getByLabel('端口').fill(String(server.port))
  await hostsDialog.getByLabel('用户').fill('tester')
  await hostsDialog.getByLabel('密码', { exact: true }).fill('test-password')
  await hostsDialog.getByRole('button', { name: '添加主机' }).click()
  const manualHost = hostsDialog.getByRole('button', { name: /manual-box/ })
  await expect(manualHost).toBeVisible({ timeout: 10_000 })
  await manualHost.click()
  // 启动时的本地标签 + 两台 SSH 主机标签。
  await expect(page.getByRole('tab')).toHaveCount(3)
  await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })

  // 面板跟随活动标签的主机：切到第二台主机后只显示它的面板实例。
  const secondPanelHost = await page.locator('.file-pane__host').evaluateAll((nodes) =>
    nodes.filter((node) => node.getAttribute('aria-hidden') !== 'true').map((node) => node.getAttribute('data-host-id')),
  )
  expect(secondPanelHost).toHaveLength(1)
  expect(secondPanelHost[0]).not.toBe(firstPanelHost)

  // —— 再开 6 个标签，凑满至少 8 个（spec 要求）——
  for (let count = 2; count < 8; count += 1) {
    await page.getByRole('button', { name: '新建会话' }).click()
    await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: /manual-box/ }).click()
    await expect(page.getByRole('tab')).toHaveCount(count + 2)
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
  }
  const sessions = page.getByRole('tablist', { name: '会话' })
  await expect(sessions.getByRole('tab')).toHaveCount(9)
  // 会话栏纵向滚动：不再有横向标签条，放不下时向下滚而不是压缩行。
  expect(await sessions.evaluate((element) => getComputedStyle(element).overflowY)).toBe('auto')

  // —— 输入只到达自己的远端会话 ——
  // 端口 0 是本地标签，SSH 标签从 1 开始。
  await sendToPort(page, 1, 'probe-first-tab')
  await sendToPort(page, 8, 'probe-last-tab')
  await expect(activeRows(page)).toContainText('probe-last-tab', { timeout: 10_000 })
  await expect(activeRows(page)).not.toContainText('probe-first-tab')

  await page.getByRole('tab', { name: /imported-box/ }).click()
  await expect(activeRows(page)).toContainText('probe-first-tab', { timeout: 10_000 })
  await expect(activeRows(page)).not.toContainText('probe-last-tab')

  // —— 关闭一个标签，其余标签仍可交互；同一主机只建一条连接 ——
  // 9 个会话时列表纵向排列（行高不压缩），最后一个会话仍可点关闭。
  await page.getByRole('button', { name: '关闭 manual-box (7)' }).click()
  await expect(page.getByRole('tab')).toHaveCount(8)
  // 端口 0 是本地标签，剩下的 SSH 标签仍从 1 开始。
  await sendToPort(page, 1, 'probe-after-close')
  await expect(activeRows(page)).toContainText('probe-after-close', { timeout: 10_000 })

  const stats = server.stats()
  expect(stats.connectionsOpened).toBe(1)
  expect(stats.shells).toBe(8)
  // 新标签用当前可见区域的实际尺寸初始化远端 PTY，而不是默认 80x24。
  expect(stats.ptySizes.length).toBe(8)
  expect(stats.ptySizes[0]?.cols).toBeGreaterThan(80)
  expect(stats.ptySizes.at(-1)).toEqual(stats.ptySizes[0])

  // —— 双击重命名标签 ——
  await page.getByRole('tab', { name: /imported-box/ }).dblclick()
  const renameInput = page.getByLabel('会话名称')
  await renameInput.fill('生产机')
  await renameInput.press('Enter')
  await expect(page.getByRole('tab', { name: '生产机' })).toBeVisible()

  await app.close()
})
