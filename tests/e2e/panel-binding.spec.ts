import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { startTestSshServer, type TestServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'

let server: TestServer
let userData: string

/** 活动标签对应的文件面板：同一时间应当只有一个是可访问的。 */
function activePanel(page: Page) {
  return page.locator('[data-testid="files-pane"][aria-hidden="false"]')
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

async function enterPassword(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', { name: '输入密码' })
  await expect(dialog).toBeVisible({ timeout: 10_000 })
  await dialog.getByLabel('密码').fill('test-password')
  await dialog.getByRole('button', { name: '连接' }).click()
}

test.beforeAll(async () => {
  userData = await mkdtemp(join(tmpdir(), 'cmdpower-panel-'))
  server = await startTestSshServer({
    sftp: new VirtualFs({
      '/etc': 'dir',
      '/etc/motd': 'hello\n',
      '/var': 'dir',
      '/var/log': 'dir',
      '/var/log/syslog': 'line\n',
    }),
  })
  await mkdir(join(userData, '.ssh'), { recursive: true })
  await writeFile(
    join(userData, '.ssh', 'config'),
    ['Host imported-box', '  HostName 127.0.0.1', `  Port ${server.port}`, '  User tester', ''].join('\n'),
    'utf8',
  )
  await mkdir(join(userData, 'local-delete', 'nested'), { recursive: true })
  await writeFile(join(userData, 'local-delete', 'nested', 'content.txt'), 'delete me', 'utf8')
})

test.afterAll(async () => {
  await server.close()
  await rm(userData, { recursive: true, force: true })
})

test('文件面板只跟随活动标签，主机切换后保留各自的浏览状态，断线后提示并在重连后恢复', async () => {
  test.setTimeout(180_000)
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      USERPROFILE: userData,
      HOME: userData,
      CMDPOWER_TEST_REMOVE_DELAY_MS: '2000',
    },
  })

  try {
    const page = await app.firstWindow()

    // 标签一：导入主机（补密码 + 首次信任指纹）
    await page.getByRole('button', { name: '主机' }).click()
    await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: /imported-box/ }).click()
    await enterPassword(page)
    await page.getByRole('dialog', { name: '确认服务器指纹' }).getByRole('button', { name: '信任并继续' }).click()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    const hostAPanelId = await activePanel(page).getAttribute('data-host-id')

    // 标签二：同一主机的第二个标签
    await page.getByRole('button', { name: '新建会话' }).click()
    await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: /imported-box/ }).click()
    await enterPassword(page)
    // 启动时的本地标签 + 两个 SSH 标签。
    await expect(page.getByRole('tab')).toHaveCount(3)
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })

    // 隐藏标签一上报的 cwd 只更新缓存，不驱动面板。
    // 端口 0 是本地标签，第一个 SSH 标签在端口 1、第二个在端口 2。
    await sendToPort(page, 1, 'pwd-report:/var/log')
    await expect(activePanel(page).getByText('跟随 /var/log')).toHaveCount(0)

    // 切回标签一，面板跟随它自己的 cwd。
    await page.getByRole('tab', { name: /imported-box$/ }).click()
    await expect(activePanel(page).getByText('跟随 /var/log')).toBeVisible({ timeout: 10_000 })
    await expect(activePanel(page).locator('.file-row--cwd')).toContainText('log')

    // 非活动标签二上报 cwd，不改变面板。
    await sendToPort(page, 2, 'pwd-report:/etc')
    await expect(activePanel(page).getByText('跟随 /var/log')).toBeVisible()
    await expect(activePanel(page).getByText('跟随 /etc')).toHaveCount(0)

    // 切到标签二，面板跟随到 /etc。
    await page.getByRole('tab', { name: 'imported-box (2)' }).click()
    await expect(activePanel(page).getByText('跟随 /etc')).toBeVisible({ timeout: 10_000 })

    // 手动展开目录即暂停跟随；这是按主机保存的状态。
    await activePanel(page).getByTestId('tree-row-/var').click()
    await expect(activePanel(page).getByText('已暂停跟随')).toBeVisible()

    // 切标签不影响暂停状态，cwd 变化也不会把面板拽走。
    await page.getByRole('tab', { name: /imported-box$/ }).click()
    await expect(activePanel(page).getByText('已暂停跟随')).toBeVisible()
    await expect(activePanel(page).getByText('跟随 /var/log')).toHaveCount(0)

    // 第二台主机：面板换成它自己的实例，切回来时保留原来的暂停状态与展开项。
    await page.getByRole('button', { name: '主机' }).click()
    const hostsDialog = page.getByRole('dialog', { name: '主机管理' })
    await hostsDialog.getByLabel('名称').fill('second-box')
    await hostsDialog.getByLabel('地址').fill('127.0.0.1')
    await hostsDialog.getByLabel('端口').fill(String(server.port))
    await hostsDialog.getByLabel('用户').fill('tester')
    await hostsDialog.getByLabel('密码', { exact: true }).fill('test-password')
    await hostsDialog.getByRole('button', { name: '添加主机' }).click()
    await hostsDialog.getByRole('button', { name: /second-box/ }).click()
    await expect(page.getByRole('tab')).toHaveCount(4)
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })

    const hostBPanelId = await activePanel(page).getAttribute('data-host-id')
    expect(hostBPanelId).not.toBe(hostAPanelId)

    // —— 本地面板切到 SSH 再切回：删除进行中的状态与禁用不能因卸载而丢失 ——
    const localDelete = join(userData, 'local-delete')
    await page.getByRole('tab', { name: '本地终端' }).click()
    const localPanel = activePanel(page)
    const localDeleteRow = localPanel.getByTestId(`tree-row-${localDelete}`)
    await expect(localDeleteRow).toBeVisible()
    await localDeleteRow.click({ button: 'right' })
    await page.getByTestId('menu-delete').click()
    await page.getByRole('dialog', { name: '删除目录' }).getByRole('button', { name: '删除' }).click()
    await expect(localPanel.getByTestId('files-deleting')).toContainText(localDelete)

    await page.getByRole('tab', { name: /imported-box$/ }).click()
    await expect(activePanel(page)).toHaveAttribute('data-host-id', hostAPanelId ?? '')
    await page.getByRole('tab', { name: '本地终端' }).click()
    const localPanelAgain = activePanel(page)
    await expect(localPanelAgain.getByTestId('files-deleting')).toContainText(localDelete)
    await expect(localPanelAgain.getByTestId('files-new-file')).toBeDisabled()
    await expect(localPanelAgain.getByTestId('files-new-folder')).toBeDisabled()
    await expect(localPanelAgain.getByTestId(`tree-row-${localDelete}`)).toHaveCount(0, { timeout: 10_000 })
    await expect(localPanelAgain.getByTestId('files-action-notice')).toContainText(`已删除目录：${localDelete}`)
    await expect(localPanelAgain.getByTestId('files-deleting')).toHaveCount(0)
    await expect(stat(localDelete)).rejects.toMatchObject({ code: 'ENOENT' })

    await page.getByRole('tab', { name: /imported-box$/ }).click()
    await expect(activePanel(page)).toHaveAttribute('data-host-id', hostAPanelId ?? '')
    await expect(activePanel(page).getByText('已暂停跟随')).toBeVisible()

    // —— 断线：面板必须停止读取并明确提示 ——
    server.dropConnections()
    await expect(page.locator('[data-status="closed"]')).toBeVisible({ timeout: 20_000 })
    await expect(activePanel(page).getByText('连接已断开')).toBeVisible()

    // —— 重连：面板恢复，保留原来的暂停状态与已展开的目录 ——
    await page.getByRole('button', { name: '重连' }).click()
    await enterPassword(page)
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await expect(activePanel(page).getByText('已暂停跟随')).toBeVisible({ timeout: 10_000 })
    await expect(activePanel(page).getByTestId('tree-row-/var')).toBeVisible({ timeout: 10_000 })
  } finally {
    await app.close()
  }
})
