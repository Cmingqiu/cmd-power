import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { startTestSshServer, type TestServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'

test('远端多选批量删除：部分失败继续其余目标并保留失败项', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-multiselect-remote-'))
  const serverSftp = new VirtualFs(
    {
      '/ms': 'dir',
      '/ms/a.txt': 'a',
      '/ms/b.txt': 'b',
      '/ms/c.txt': 'c',
      '/ms/after.txt': 'after',
      '/lock-dir': 'dir',
      '/lock-dir/locked.txt': 'locked',
    },
    { readOnlyPrefixes: ['/ms/b.txt', '/lock-dir/locked.txt'] },
  )
  let server: TestServer | undefined
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    server = await startTestSshServer({ sftp: serverSftp })
    await mkdir(join(userData, '.ssh'), { recursive: true })
    await writeFile(
      join(userData, '.ssh', 'config'),
      ['Host imported-box', '  HostName 127.0.0.1', `  Port ${server.port}`, '  User tester', ''].join('\n'),
      'utf8',
    )
    app = await electron.launch({
      args: ['.'],
      env: {
        ...process.env,
        CMDPOWER_USER_DATA: userData,
        CMDPOWER_NO_WEBGL: '1',
        USERPROFILE: userData,
        HOME: userData,
        CMDPOWER_TEST_REMOVE_DELAY_MS: '1500',
      },
    })
    const page = await app.firstWindow()
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible({ timeout: 20_000 })
    await page.getByRole('button', { name: '主机' }).click()
    const hostDialog = page.getByRole('dialog', { name: '主机管理' })
    const importedHost = hostDialog.getByRole('button', { name: /imported-box/ })
    await expect(importedHost).toBeVisible({ timeout: 10_000 })
    await importedHost.click()
    const passwordDialog = page.getByRole('dialog', { name: '输入密码' })
    await expect(passwordDialog).toBeVisible({ timeout: 10_000 })
    await passwordDialog.getByLabel('密码').fill('test-password')
    await passwordDialog.getByRole('button', { name: '连接' }).click()
    const hostKeyDialog = page.getByRole('dialog', { name: '确认服务器指纹' })
    await expect(hostKeyDialog).toBeVisible({ timeout: 15_000 })
    await hostKeyDialog.getByRole('button', { name: '信任并继续' }).click()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })

    const panel = page.locator('[data-testid="files-pane"][aria-hidden="false"]')
    const row = (path: string) => panel.getByTestId(`tree-row-${path}`)
    const count = panel.getByTestId('files-selection-count')
    const selectedNames = panel.locator('.file-tree .file-row--selected .file-row__name')

    await expect(row('/ms')).toBeVisible({ timeout: 15_000 })
    await row('/ms').click()
    await expect(row('/ms/a.txt')).toBeVisible({ timeout: 10_000 })
    await row('/ms/a.txt').click()
    await row('/ms/b.txt').click({ modifiers: ['Control'] })
    await row('/ms/c.txt').click({ modifiers: ['Control'] })
    await expect(count).toHaveText('已选择 3 项')
    await expect(panel.getByTestId('files-status-download')).toBeDisabled()

    await row('/ms/a.txt').click({ button: 'right' })
    await expect(page.getByTestId('menu-delete')).toHaveText('删除 3 项')
    await expect(page.getByTestId('menu-rename')).toBeDisabled()
    await expect(page.getByTestId('menu-download')).toBeDisabled()
    await expect(page.getByTestId('menu-upload')).toBeEnabled()
    await expect(page.getByTestId('menu-upload-folder')).toBeEnabled()
    await expect(page.getByTestId('menu-new-folder')).toBeEnabled()
    await page.getByTestId('menu-delete').click()
    const dialog = page.getByRole('dialog', { name: '删除 3 项' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByTestId('files-delete-paths').locator('li')).toHaveText([
      '/ms/a.txt',
      '/ms/b.txt',
      '/ms/c.txt',
    ])
    await dialog.getByRole('button', { name: '删除' }).click()

    await expect(panel.getByTestId('files-action-notice')).toHaveText('已删除 2 项，1 项删除失败', {
      timeout: 20_000,
    })
    const error = panel.locator('.files__error')
    await expect(error).toContainText('删除失败：/ms/b.txt')
    await expect(error).toContainText('远端权限不足')
    await expect(error).toContainText('E_SFTP_PERMISSION')
    await expect(panel.getByTestId('files-deleting')).toHaveCount(0)
    expect(serverSftp.get('/ms/a.txt')).toBeUndefined()
    expect(serverSftp.get('/ms/c.txt')).toBeUndefined()
    expect(serverSftp.get('/ms/b.txt')).toBeDefined()
    expect(serverSftp.get('/ms/after.txt')).toBeDefined()
    await expect(row('/ms/a.txt')).toHaveCount(0)
    await expect(row('/ms/c.txt')).toHaveCount(0)
    await expect(row('/ms/b.txt')).toBeVisible()
    await expect(selectedNames).toHaveText(['b.txt'])
    await expect(count).toHaveCount(0)

    // 数据源换代（切本地标签再切回）清空选择与锚点。
    await page.getByRole('tab', { name: '本地终端', exact: true }).click()
    await page.getByRole('tab', { name: /imported-box/ }).click()
    await expect(row('/ms')).toBeVisible({ timeout: 15_000 })
    await expect(panel.locator('.file-tree .file-row--selected')).toHaveCount(0)

    // 删除进行中切走再切回：旧一代的收尾不得清掉新一代已展开的目录与缓存。
    await row('/lock-dir').click()
    await expect(row('/lock-dir/locked.txt')).toBeVisible({ timeout: 10_000 })
    await row('/lock-dir').click({ button: 'right' })
    await expect(page.getByTestId('menu-delete')).toHaveText('删除')
    await page.getByTestId('menu-delete').click()
    const lockDialog = page.getByRole('dialog', { name: '删除目录' })
    await lockDialog.getByRole('button', { name: '删除' }).click()
    await expect(panel.getByTestId('files-deleting')).toContainText('正在删除目录：/lock-dir')
    await page.getByRole('tab', { name: '本地终端', exact: true }).click()
    await page.getByRole('tab', { name: /imported-box/ }).click()
    await expect(row('/lock-dir')).toBeVisible({ timeout: 15_000 })
    await expect(panel.getByTestId('files-deleting')).toHaveCount(0, { timeout: 20_000 })
    await expect(panel.locator('.files__error')).toContainText('/lock-dir/locked.txt')
    await expect(row('/lock-dir/locked.txt')).toBeVisible({ timeout: 10_000 })
  } finally {
    await app?.close()
    await server?.close()
    await rm(userData, { recursive: true, force: true })
  }
})
