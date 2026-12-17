import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { createHostKeyPem, startTestSshServer, type TestServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'

let server: TestServer
let userData: string

function fixtureFs(): VirtualFs {
  return new VirtualFs({ '/etc': 'dir', '/var': 'dir' })
}

async function startOn(port: number, hostKeyPem: string): Promise<TestServer> {
  // 服务端关闭后端口可能短暂处于释放中，重试到监听成功。
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      return await startTestSshServer({ port, hostKeyPem, sftp: fixtureFs() })
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  throw new Error(`无法在端口 ${port} 上重启测试 SSH 服务`)
}

/** 导入主机没有保存凭据，每次（重）连都要补一次性密码。 */
async function enterPassword(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', { name: '输入密码' })
  await expect(dialog).toBeVisible({ timeout: 10_000 })
  await dialog.getByLabel('密码').fill('test-password')
  await dialog.getByRole('button', { name: '连接' }).click()
}

test.beforeAll(async () => {
  userData = await mkdtemp(join(tmpdir(), 'cmdpower-known-hosts-'))
  server = await startTestSshServer({ sftp: fixtureFs() })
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

test('已知主机：公钥变化时阻断、删除记录后重新确认并写入新记录', async () => {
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
    const knownHostsFile = join(userData, 'known_hosts')

    // —— 首次连接：确认未知指纹，写入 known_hosts ——
    await page.getByRole('button', { name: '主机' }).click()
    await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: /imported-box/ }).click()
    await enterPassword(page)
    const hostKeyDialog = page.getByRole('dialog', { name: '确认服务器指纹' })
    await expect(hostKeyDialog).toBeVisible({ timeout: 15_000 })
    await expect(hostKeyDialog).toContainText('SHA256:')
    await hostKeyDialog.getByRole('button', { name: '信任并继续' }).click()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })

    const oldRecord = (await readFile(knownHostsFile, 'utf8')).trim()
    expect(oldRecord).toContain('[127.0.0.1]:')

    // —— 已知主机界面列出主机、算法与 SHA256 指纹 ——
    const openKnownHosts = async () => {
      await page.getByRole('button', { name: '主机' }).click()
      await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: '已知主机' }).click()
      const dialog = page.getByRole('dialog', { name: '已知主机' })
      await expect(dialog).toBeVisible()
      return dialog
    }
    const known = await openKnownHosts()
    await expect(known.getByText('[127.0.0.1]:')).toBeVisible()
    await expect(known.locator('.known-hosts__fingerprint')).toContainText('SHA256:')
    await known.getByRole('button', { name: '关闭' }).click()

    // —— 服务器换了一把主机密钥（同端口），重连必须被阻断而不是静默覆盖 ——
    const port = server.port
    await server.close()
    server = await startOn(port, createHostKeyPem())

    await expect(page.locator('[data-status="closed"]')).toBeVisible({ timeout: 20_000 })
    await page.getByRole('button', { name: '重连' }).click()
    await enterPassword(page)
    await expect(page.locator('[data-status="failed"]')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('session-notice')).toContainText('E_HOSTKEY_MISMATCH')
    await expect(page.getByTestId('session-notice')).toContainText('中间人')
    // 不存在「一键忽略」的路径：只有重连入口，没有继续连接。
    await expect(page.getByRole('button', { name: /忽略|仍然连接|继续连接/ })).toHaveCount(0)

    // —— 删除旧记录：二次确认后落盘清空 ——
    const knownAfterBlock = await openKnownHosts()
    await knownAfterBlock.getByRole('button', { name: '删除' }).first().click()
    const confirm = page.getByRole('dialog', { name: '删除已知主机' })
    await expect(confirm).toContainText('[127.0.0.1]:')

    // 嵌套确认只关最上层：Esc 取消确认后，已知主机列表仍在。
    await page.keyboard.press('Escape')
    await expect(confirm).toBeHidden()
    await expect(knownAfterBlock).toBeVisible()

    await knownAfterBlock.getByRole('button', { name: '删除' }).first().click()
    await expect(confirm).toBeVisible()
    await confirm.getByRole('button', { name: '删除' }).click()
    await expect(knownAfterBlock.getByText('还没有记录')).toBeVisible({ timeout: 10_000 })
    expect((await readFile(knownHostsFile, 'utf8')).trim()).toBe('')
    await page.keyboard.press('Escape')
    await expect(knownAfterBlock).toBeHidden()

    // —— 再次连接：重新展示指纹，确认后写入新记录 ——
    await page.getByRole('button', { name: '重连' }).click()
    await enterPassword(page)
    const reConfirm = page.getByRole('dialog', { name: '确认服务器指纹' })
    await expect(reConfirm).toBeVisible({ timeout: 20_000 })
    await reConfirm.getByRole('button', { name: '信任并继续' }).click()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })

    const newRecord = (await readFile(knownHostsFile, 'utf8')).trim()
    expect(newRecord).toContain('[127.0.0.1]:')
    expect(newRecord).not.toBe(oldRecord)
  } finally {
    await app.close()
  }
})
