import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { startTestSshServer, type TestServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'

let server: TestServer
let userData: string
let downloadDir: string

test.beforeAll(async () => {
  userData = await mkdtemp(join(tmpdir(), 'cmdpower-transfer-close-'))
  downloadDir = join(userData, 'downloads')
  await mkdir(downloadDir, { recursive: true })
  server = await startTestSshServer({
    sftp: new VirtualFs({
      '/data': 'dir',
      '/data/big.txt': 'download-me\n',
    }),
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

test('有未完成下载时关标签先确认：取消保留标签，传输完成后才能关闭', async () => {
  test.setTimeout(180_000)
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      CMDPOWER_TEST_DOWNLOAD_DIR: downloadDir,
      // 让传输在 e2e 里保持「进行中」足够久，才能稳定点到关标签。
      CMDPOWER_TEST_TRANSFER_DELAY_MS: '1500',
      USERPROFILE: userData,
      HOME: userData,
    },
  })

  try {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: '主机' }).click()
    await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: /imported-box/ }).click()
    const passwordDialog = page.getByRole('dialog', { name: '输入密码' })
    await expect(passwordDialog).toBeVisible({ timeout: 10_000 })
    await passwordDialog.getByLabel('密码').fill('test-password')
    await passwordDialog.getByRole('button', { name: '连接' }).click()
    const hostKeyDialog = page.getByRole('dialog', { name: '确认服务器指纹' })
    await expect(hostKeyDialog).toBeVisible({ timeout: 15_000 })
    await hostKeyDialog.getByRole('button', { name: '信任并继续' }).click()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })

    const panel = page.locator('[data-testid="files-pane"][aria-hidden="false"]')
    await panel.getByTestId('tree-row-/data').click()
    await panel.getByTestId('tree-row-/data/big.txt').click()
    // 下载已不在头部：从底部状态条进入（右键菜单同样可达）。
    await page.getByTestId('files-status-download').click()

    // —— 传输进行中关闭标签：必须确认 ——
    await page.getByRole('button', { name: '关闭 imported-box' }).click()
    const confirm = page.getByRole('dialog', { name: '关闭会话' })
    await expect(confirm).toBeVisible({ timeout: 10_000 })
    await expect(confirm).toContainText('未完成的上传或下载')
    await confirm.getByRole('button', { name: '取消', exact: true }).click()
    await expect(confirm).toBeHidden()
    // 启动时的本地标签 + 这台 SSH 标签。
    await expect(page.getByRole('tab')).toHaveCount(2)

    // 传输仍然完成，文件内容完整。
    await expect
      .poll(async () => readFile(join(downloadDir, 'big.txt'), 'utf8').catch(() => ''), { timeout: 20_000 })
      .toBe('download-me\n')

    // 没有进行中的传输后，关闭不再确认。
    await page.getByRole('button', { name: '关闭 imported-box' }).click()
    await expect(page.getByRole('dialog', { name: '关闭会话' })).toHaveCount(0)
    // 只剩启动时的本地标签。
    await expect(page.getByRole('tab')).toHaveCount(1)
  } finally {
    await app.close()
  }
})
