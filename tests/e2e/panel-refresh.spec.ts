import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { startTestSshServer, type TestServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'

let server: TestServer
let userData: string
let vfs: VirtualFs

function activePanel(page: Page) {
  return page.locator('[data-testid="files-pane"][aria-hidden="false"]')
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

test.beforeAll(async () => {
  userData = await mkdtemp(join(tmpdir(), 'cmdpower-panel-refresh-'))
  vfs = new VirtualFs({
    '/etc': 'dir',
    '/etc/motd': 'hello\n',
    '/var': 'dir',
    '/var/log': 'dir',
    '/var/log/syslog': 'line\n',
    '/var/log/deep': 'dir',
    '/var/log/deep/file.txt': 'deep\n',
  })
  server = await startTestSshServer({ sftp: vfs })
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

test('工具栏按钮单行不折行；刷新整树重读并保留展开与选中', async () => {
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
    await connect(page)

    const panel = activePanel(page)
    await expect(panel).toBeVisible({ timeout: 15_000 })
    // —— 头部恰好五个操作：搜索 / 新建文件 / 新建目录 / 刷新 / 全部折叠 ——
    const ops = panel.locator('.files__ops button')
    await expect(ops).toHaveCount(5)
    await expect(panel.getByTestId('files-search')).toBeVisible()
    await expect(panel.getByTestId('files-new-file')).toBeVisible()
    await expect(panel.getByTestId('files-new-folder')).toBeVisible()
    await expect(panel.getByTestId('files-refresh')).toBeVisible()
    await expect(panel.getByTestId('files-collapse-all')).toBeVisible()
    const refresh = panel.getByTestId('files-refresh')

    // —— 展开两级目录后记录行数 ——
    await panel.getByTestId('tree-row-/var').click()
    await panel.getByTestId('tree-row-/var/log').click()
    await expect(panel.getByTestId('tree-row-/var/log/syslog')).toBeVisible()
    await expect(panel.getByTestId('tree-row-/var/log/deep')).toBeVisible()
    const expandedRows = await panel.locator('.file-row').count()
    expect(expandedRows).toBe(5)

    // —— 刷新：已展开目录的内容与展开态都还在，行数不减少 ——
    await refresh.click()
    await expect(panel.locator('.file-row')).toHaveCount(expandedRows)
    await expect(panel.getByTestId('tree-row-/var/log/syslog')).toBeVisible()
    await expect(panel.getByTestId('tree-row-/var/log/deep')).toBeVisible()

    // —— 远端外部新增目录：刷新后能看到 ——
    vfs.mkdir('/var/log/added-later')
    await refresh.click()
    await expect(panel.getByTestId('tree-row-/var/log/added-later')).toBeVisible({ timeout: 10_000 })

    // —— 选中项在刷新后保留 ——
    await panel.getByTestId('tree-row-/var/log/syslog').click()
    await expect(panel.locator('.file-row--selected')).toContainText('syslog')
    await refresh.click()
    await expect(panel.locator('.file-row--selected')).toContainText('syslog')
    await expect(panel.getByTestId('tree-row-/var/log/syslog')).toBeVisible()

    // —— 选中的条目在远端消失后，刷新会清掉选中 ——
    await panel.getByTestId('tree-row-/var/log/added-later').click()
    vfs.remove('/var/log/added-later')
    await refresh.click()
    await expect(panel.getByTestId('tree-row-/var/log/added-later')).toHaveCount(0, { timeout: 10_000 })
    await expect(panel.locator('.file-row--selected')).toHaveCount(0)

    // —— 头部：最窄 220px 时五颗操作仍单行不折行（图标比旧文字按钮窄）——
    const boxes = await ops.evaluateAll((nodes) =>
      nodes.map((node) => {
        const rect = node.getBoundingClientRect()
        return { top: Math.round(rect.top), height: Math.round(rect.height) }
      }),
    )
    expect(new Set(boxes.map((box) => box.top)).size).toBe(1)
    expect(new Set(boxes.map((box) => box.height)).size).toBe(1)
    for (const box of boxes) expect(box.height).toBeLessThan(30)

    // —— 全部折叠：只剩根层级（/etc 与 /var 两行）——
    await panel.getByTestId('files-collapse-all').click()
    await expect(panel.locator('.file-row')).toHaveCount(2)
    await expect(panel.getByTestId('tree-row-/var')).toBeVisible()
    await expect(panel.getByTestId('tree-row-/var/log')).toHaveCount(0)  } finally {
    await app.close()
  }
})
