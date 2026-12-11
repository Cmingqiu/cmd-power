import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { startTestSshServer, type TestServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'

let fastServer: TestServer
let slowServer: TestServer
let userData: string

function activePanel(page: Page) {
  return page.locator('[data-testid="files-pane"][aria-hidden="false"]')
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

async function connect(page: Page, hostName: string): Promise<void> {
  await page.getByRole('button', { name: '主机' }).click()
  await page
    .getByRole('dialog', { name: '主机管理' })
    .getByRole('button', { name: new RegExp(hostName) })
    .click()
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

/**
 * 慢树：搜索一旦跑起来要读几千层目录，取消才有稳定可点击的时间窗。
 * 命中结果放在根下很浅的 /hits，确保取消时已经有「已得结果」可保留。
 */
function seedSlowTree(vfs: VirtualFs): void {
  vfs.mkdir('/hits')
  vfs.write('/hits/zzz-a.txt', Buffer.from('a'))
  vfs.write('/hits/zzz-b.txt', Buffer.from('b'))
  vfs.mkdir('/slow')
  for (let index = 0; index < 1000; index += 1) {
    vfs.mkdir(`/slow/d${index}`)
    vfs.mkdir(`/slow/d${index}/level`)
    vfs.mkdir(`/slow/d${index}/level/leaf`)
  }
}

test.beforeAll(async () => {
  userData = await mkdtemp(join(tmpdir(), 'cmdpower-files-search-'))
  fastServer = await startTestSshServer({
    sftp: new VirtualFs({
      '/etc': 'dir',
      '/etc/motd': 'hello\n',
      '/project': 'dir',
      '/project/src': 'dir',
      '/project/src/deep': 'dir',
      '/project/src/deep/a': 'dir',
      '/project/src/deep/a/needle.txt': 'search me\n',
      '/project/docs': 'dir',
      '/project/docs/readme.md': '# docs\n',
      '/var': 'dir',
      '/var/log': 'dir',
      '/var/log/syslog': 'line\n',
    }),
  })
  const slowFs = new VirtualFs({ '/etc': 'dir', '/etc/motd': 'hello\n' })
  seedSlowTree(slowFs)
  slowServer = await startTestSshServer({ sftp: slowFs })

  await mkdir(join(userData, '.ssh'), { recursive: true })
  await writeFile(
    join(userData, '.ssh', 'config'),
    [
      'Host imported-fast',
      '  HostName 127.0.0.1',
      `  Port ${fastServer.port}`,
      '  User tester',
      'Host imported-slow',
      '  HostName 127.0.0.1',
      `  Port ${slowServer.port}`,
      '  User tester',
      '',
    ].join('\n'),
    'utf8',
  )
})

test.afterAll(async () => {
  await Promise.all([fastServer.close(), slowServer.close()])
  await rm(userData, { recursive: true, force: true })
})

test('搜索命中深层文件、结果可继续打开，Esc 关闭恢复原树，全部折叠只留根层', async () => {
  test.setTimeout(180_000)
  const app = await launch()
  try {
    const page = await app.firstWindow()
    await connect(page, 'imported-fast')
    const panel = activePanel(page)
    await expect(panel).toBeVisible({ timeout: 15_000 })
    // 回归：头部仍是恰好五操作，搜索已启用（不再是 disabled 占位）。
    await expect(panel.locator('.files__ops button')).toHaveCount(5)
    const searchButton = panel.getByTestId('files-search')
    await expect(searchButton).toBeEnabled()

    // 搜索前的展开态基准
    await panel.getByTestId('tree-row-/var').click()
    await expect(panel.getByTestId('tree-row-/var/log')).toBeVisible()

    // 点搜索 → 内联输入框展开并拿到焦点；Esc 关闭后原树（含展开态）恢复
    await searchButton.click()
    const input = panel.getByTestId('files-search-input')
    await expect(input).toBeFocused()
    await input.fill('needle')
    await input.press('Escape')
    await expect(panel.getByTestId('files-search-bar')).toHaveCount(0)
    await expect(panel.getByTestId('tree-row-/var/log')).toBeVisible()

    // 回车开始搜索；结果行显示相对根的路径
    await searchButton.click()
    await panel.getByTestId('files-search-input').fill('needle')
    await panel.getByTestId('files-search-input').press('Enter')
    const hit = panel.getByTestId('search-row-/project/src/deep/a/needle.txt')
    await expect(hit).toBeVisible({ timeout: 20_000 })
    await expect(panel.getByTestId('files-search-status')).toHaveAttribute('data-state', 'done')
    await expect(panel.getByTestId('files-search-status')).toContainText('找到')
    await expect(hit).toContainText('project/src/deep/a/needle.txt')

    // 在结果里继续打开：回到树、展开父链并选中
    await hit.click()
    await expect(panel.getByTestId('files-search-bar')).toHaveCount(0)
    await expect(panel.getByTestId('tree-row-/project/src/deep/a/needle.txt')).toBeVisible({ timeout: 10_000 })
    await expect(panel.locator('.file-row--selected')).toContainText('needle.txt')

    // 命中目录也可以直接打开：搜索 docs → 点结果 → 目录在树里展开
    await searchButton.click()
    await panel.getByTestId('files-search-input').fill('docs')
    await panel.getByTestId('files-search-input').press('Enter')
    const dirHit = panel.getByTestId('search-row-/project/docs')
    await expect(dirHit).toBeVisible({ timeout: 20_000 })
    await dirHit.click()
    await expect(panel.getByTestId('tree-row-/project/docs/readme.md')).toBeVisible({ timeout: 10_000 })

    // 全部折叠：只剩根层级（etc / project / var）
    await panel.getByTestId('files-collapse-all').click()
    await expect(panel.locator('.file-row')).toHaveCount(3)
    await expect(panel.getByTestId('tree-row-/project')).toBeVisible()
    await expect(panel.getByTestId('tree-row-/project/src')).toHaveCount(0)
    await expect(panel.getByTestId('tree-row-/var/log')).toHaveCount(0)
  } finally {
    await app.close()
  }
})

test('搜索可取消：保留已得结果并提示未搜完，取消后面板仍可操作', async () => {
  test.setTimeout(180_000)
  const app = await launch()
  try {
    const page = await app.firstWindow()
    await connect(page, 'imported-slow')
    const panel = activePanel(page)
    await expect(panel).toBeVisible({ timeout: 15_000 })

    // 展开 /slow 作为搜索前的展开态基准
    await panel.getByTestId('tree-row-/slow').click()
    await expect(panel.getByTestId('tree-row-/slow/d0')).toBeVisible({ timeout: 15_000 })

    await panel.getByTestId('files-search').click()
    await panel.getByTestId('files-search-input').fill('zzz')
    await panel.getByTestId('files-search-input').press('Enter')
    const cancel = panel.getByTestId('files-search-cancel')
    await expect(cancel).toBeVisible()
    await expect(panel.getByTestId('files-search-status')).toHaveAttribute('data-state', 'running')
    await expect(panel.getByTestId('files-search-status')).toContainText('正在搜索')

    // 让深层目录读到一半再取消：已得结果（/hits 下的命中）必须留下
    await page.waitForTimeout(150)
    await cancel.click()
    const status = panel.getByTestId('files-search-status')
    await expect(status).toHaveAttribute('data-state', 'partial', { timeout: 20_000 })
    await expect(status).toContainText('未搜完')
    await expect(panel.getByTestId('search-row-/hits/zzz-a.txt')).toBeVisible()
    await expect(panel.getByTestId('files-search-cancel')).toHaveCount(0)

    // 关闭搜索：回到树，搜索前的展开态仍在
    await panel.getByTestId('files-search-close').click()
    await expect(panel.getByTestId('files-search-bar')).toHaveCount(0)
    await expect(panel.getByTestId('tree-row-/slow/d0')).toBeVisible()

    // 取消不阻塞面板：还能继续展开其它目录
    await panel.getByTestId('tree-row-/etc').click()
    await expect(panel.getByTestId('tree-row-/etc/motd')).toBeVisible({ timeout: 10_000 })
  } finally {
    await app.close()
  }
})
