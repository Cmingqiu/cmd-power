import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { startTestSshServer, type TestServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'

let server: TestServer
let userData: string
let uploadSource: string
let uploadFolder: string
let downloadDir: string
let serverSftp: VirtualFs

test.beforeAll(async () => {
  userData = await mkdtemp(join(tmpdir(), 'cmdpower-e2e-'))
  uploadSource = join(userData, 'incoming.txt')
  await writeFile(uploadSource, 'uploaded-by-e2e', 'utf8')
  uploadFolder = join(userData, 'upload-folder', 'incoming.txt')
  await mkdir(join(uploadFolder, 'nested', 'empty'), { recursive: true })
  await writeFile(join(uploadFolder, 'top.txt'), 'top-by-e2e', 'utf8')
  await writeFile(join(uploadFolder, 'nested', 'deep.txt'), 'deep-by-e2e', 'utf8')
  const linkTarget = join(userData, 'outside-upload-link')
  await mkdir(linkTarget, { recursive: true })
  await writeFile(join(linkTarget, 'secret.txt'), 'must-not-upload', 'utf8')
  await symlink(linkTarget, join(uploadFolder, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  downloadDir = join(userData, 'downloads')
  await mkdir(downloadDir, { recursive: true })

  serverSftp = new VirtualFs(
    {
      '/etc': 'dir',
      '/etc/motd': 'hello cmdpower\n',
      '/var': 'dir',
      '/var/log': 'dir',
      '/var/log/syslog': 'line\n',
      '/remove-tree': 'dir',
      '/remove-tree/.hidden': 'hidden',
      '/remove-tree/deep': 'dir',
      '/remove-tree/deep/content.txt': 'content',
      '/remove-tree/empty': 'dir',
      '/locked-tree': 'dir',
      '/locked-tree/a-first.txt': 'first',
      '/locked-tree/locked.txt': 'locked',
      '/locked-tree/tail.txt': 'tail',
    },
    { readOnlyPrefixes: ['/locked-tree/locked.txt'] },
  )
  server = await startTestSshServer({ sftp: serverSftp })

  // 隔离的 HOME：让应用只看到这台测试机写下的 ~/.ssh/config。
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

test('~/.ssh/config 导入主机与应用内自建主机都能连上', async () => {
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      USERPROFILE: userData,
      HOME: userData,
      // 绕开原生文件对话框：主进程在测试模式下直接使用这两个路径。
      CMDPOWER_TEST_UPLOAD_PATH: uploadSource,
      CMDPOWER_TEST_UPLOAD_FOLDER_PATH: uploadFolder,
      CMDPOWER_TEST_DOWNLOAD_DIR: downloadDir,
      CMDPOWER_TEST_REMOVE_DELAY_MS: '600',
    },
  })

  const page = await app.firstWindow()

  // —— 路径一：来自 ~/.ssh/config 的导入主机（只读、无凭据、连接时补密码）——
  await page.getByRole('button', { name: '主机' }).click()
  const dialog = page.getByRole('dialog', { name: '主机管理' })
  const importedHost = dialog.getByRole('button', { name: /imported-box/ })
  await expect(importedHost).toBeVisible({ timeout: 10_000 })
  await expect(importedHost).toContainText('来自 ~/.ssh/config')
  await expect(dialog.getByRole('button', { name: '重命名' })).toBeVisible()

  await importedHost.click()
  const passwordDialog = page.getByRole('dialog', { name: '输入密码' })
  await expect(passwordDialog).toBeVisible({ timeout: 10_000 })
  await passwordDialog.getByLabel('密码').fill('test-password')
  await passwordDialog.getByRole('button', { name: '连接' }).click()

  const hostKeyDialog = page.getByRole('dialog', { name: '确认服务器指纹' })
  await expect(hostKeyDialog).toBeVisible({ timeout: 15_000 })
  await expect(hostKeyDialog).toContainText('SHA256:')
  await hostKeyDialog.getByRole('button', { name: '信任并继续' }).click()
  await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
  // 启动时的本地标签也是一个终端：断言只作用于当前活动的 SSH 标签。
  await expect(page.locator('.terminal-layer--active .xterm-rows')).toContainText('$', { timeout: 15_000 })

  // 数据面：渲染进程经 MessagePort 发输入 → 远端回显 → 屏上可见。
  const sent = await page.evaluate(() => {
    const port = (window as unknown as { __termPort?: MessagePort }).__termPort
    if (!port) return 'no-port'
    port.postMessage({ t: 'input', data: new TextEncoder().encode('probe-1').buffer })
    return 'sent'
  })
  expect(sent).toBe('sent')
  await expect(page.locator('.terminal-layer--active .xterm-rows')).toContainText('probe-1', { timeout: 10_000 })

  // —— 右栏文件面板：懒加载目录树（树的每一行带 tree-row-<路径>）——
  const filePanel = page.locator('[data-testid="files-pane"][aria-hidden="false"]')
  await expect(filePanel.getByTestId('tree-row-/etc')).toBeVisible({ timeout: 15_000 })
  await expect(filePanel.getByTestId('tree-row-/var')).toBeVisible()

  // —— 远端尚未上报 OSC 7：跟随状态必须明确提示不可用，而不是留空或误报 ——
  await expect(filePanel.locator('.files__follow-text')).toHaveText('跟随不可用（远端未上报目录）')

  // —— 跟随远端 cwd（OSC 7）：先跟随，再手动浏览触发暂停，最后恢复 ——
  await page.evaluate(() => {
    const port = (window as unknown as { __termPort?: MessagePort }).__termPort
    port?.postMessage({ t: 'input', data: new TextEncoder().encode('pwd-report:/var/log').buffer })
  })
  await expect(filePanel.getByText('跟随 /var/log')).toBeVisible({ timeout: 10_000 })

  // 未展开前不应出现子项，展开后才加载；点击目录同时视为手动接管 → 暂停跟随。
  await expect(filePanel.getByTestId('tree-row-/etc/motd')).toHaveCount(0)
  await filePanel.getByTestId('tree-row-/etc').click()
  await expect(filePanel.getByTestId('tree-row-/etc/motd')).toBeVisible({ timeout: 10_000 })
  await expect(filePanel.getByText('已暂停跟随')).toBeVisible()

  await filePanel.getByRole('button', { name: '恢复跟随' }).click()
  await expect(filePanel.getByText('跟随 /var/log')).toBeVisible()

  // —— 文件操作：新建目录 → 重命名 → 删除（入口是头部五操作与右键菜单）——

  // 新建目录：右键菜单的 menu-new-folder（头部五操作里同样有 files-new-folder）。
  // 右键 /etc 即选中它，落点是这个目录；不再先左键点一次 —— 那会把 /etc 展开（e2e 有跟随恢复，点击顺序会影响展开态）。
  await filePanel.getByTestId('tree-row-/etc').click({ button: 'right' })
  await page.getByTestId('menu-new-folder').click()
  const mkdirDialog = page.getByRole('dialog', { name: '新建目录' })
  await mkdirDialog.getByLabel('目录名').fill('e2e-dir')
  await mkdirDialog.getByRole('button', { name: '创建' }).click()
  await expect(filePanel.getByTestId('tree-row-/etc/e2e-dir')).toBeVisible({ timeout: 10_000 })

  // 重命名 / 删除：右键菜单项。
  await filePanel.getByTestId('tree-row-/etc/e2e-dir').click({ button: 'right' })
  await page.getByTestId('menu-rename').click()
  const renameDialog = page.getByRole('dialog', { name: '重命名' })
  await renameDialog.getByLabel('新名称').fill('e2e-renamed')
  await renameDialog.getByRole('button', { name: '保存' }).click()
  await expect(filePanel.getByTestId('tree-row-/etc/e2e-renamed')).toBeVisible({ timeout: 10_000 })

  await filePanel.getByTestId('tree-row-/etc/e2e-renamed').click({ button: 'right' })
  await page.getByTestId('menu-delete').click()
  const removeDialog = page.getByRole('dialog', { name: '删除目录' })
  await expect(removeDialog).toContainText(`将永久删除目录：/etc/e2e-renamed`)
  await expect(removeDialog).toContainText('所有内容（包括隐藏项）')
  await expect(removeDialog).toContainText('此操作不可撤销')
  await removeDialog.getByRole('button', { name: '删除' }).click()
  await expect(filePanel.getByTestId('files-deleting')).toContainText('/etc/e2e-renamed')
  await expect(filePanel.getByTestId('files-new-file')).toBeDisabled()
  await expect(filePanel.getByTestId('files-new-folder')).toBeDisabled()
  await expect(filePanel.getByTestId('files-status-upload')).toBeDisabled()
  await expect(filePanel.getByTestId('tree-row-/etc/e2e-renamed')).toHaveCount(0, { timeout: 10_000 })
  await expect(filePanel.getByTestId('files-action-notice')).toContainText('已删除目录：/etc/e2e-renamed')
  await expect(filePanel.getByTestId('files-deleting')).toHaveCount(0)

  // —— 递归删除远端非空目录：确认后删除内容，过程中锁定修改入口 ——
  const removeTreeRow = filePanel.getByTestId('tree-row-/remove-tree')
  await expect(removeTreeRow).toBeVisible()
  await removeTreeRow.click({ button: 'right' })
  await page.getByTestId('menu-delete').click()
  const removeTreeDialog = page.getByRole('dialog', { name: '删除目录' })
  await expect(removeTreeDialog).toContainText('将永久删除目录：/remove-tree')
  await expect(removeTreeDialog).toContainText('所有内容（包括隐藏项）')
  await removeTreeDialog.getByRole('button', { name: '删除' }).click()
  await expect(filePanel.getByTestId('files-deleting')).toContainText('/remove-tree')
  await expect(filePanel.getByTestId('files-new-file')).toBeDisabled()
  await expect(filePanel.getByTestId('files-new-folder')).toBeDisabled()
  await expect(filePanel.getByTestId('files-status-upload')).toBeDisabled()
  await removeTreeRow.click({ button: 'right' })
  await expect(page.getByTestId('menu-delete')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(filePanel.getByTestId('tree-row-/remove-tree')).toHaveCount(0, { timeout: 10_000 })
  await expect(filePanel.getByTestId('files-action-notice')).toContainText('已删除目录：/remove-tree')
  await expect(serverSftp.get('/remove-tree')).toBeUndefined()
  await expect(serverSftp.get('/var/log/syslog')).toBeDefined()

  // —— 递归删除失败：保留目标和剩余项，并带出实际失败的深层路径 ——
  const lockedRow = filePanel.getByTestId('tree-row-/locked-tree')
  await lockedRow.click({ button: 'right' })
  await page.getByTestId('menu-delete').click()
  const lockedDialog = page.getByRole('dialog', { name: '删除目录' })
  await lockedDialog.getByRole('button', { name: '删除' }).click()
  await expect(filePanel.locator('.files__error')).toContainText(
    '删除失败：远端权限不足 · E_SFTP_PERMISSION：/locked-tree/locked.txt',
  )
  await expect(lockedRow).toBeVisible()
  await expect(lockedRow).toContainText('locked-tree')
  await expect.poll(() => serverSftp.get('/locked-tree/a-first.txt')).toBeUndefined()
  await expect.poll(() => serverSftp.get('/locked-tree/locked.txt')).toBeDefined()
  await expect.poll(() => serverSftp.get('/locked-tree/tail.txt')).toBeDefined()
  await expect(page.getByTestId('files-deleting')).toHaveCount(0)

  // —— 上传 → 同名冲突（跳过）→ 下载：底部状态条入口 ——
  // 用 /etc 的右键「上传」而不是左键先点一下：左键会触发 onActivate 把已展开的 /etc 折叠，
  // 上传虽成功但新文件行不会渲染。右键只改选中，展开态保持。
  await filePanel.getByTestId('tree-row-/etc').click({ button: 'right' })
  await page.getByTestId('menu-upload').click()
  const uploadedRow = filePanel.getByTestId('tree-row-/etc/incoming.txt')
  await expect(uploadedRow).toBeVisible({ timeout: 10_000 })

  await page.getByTestId('files-status-upload').click()
  await page.getByTestId('files-upload-file').click()
  const conflictDialog = page.getByRole('dialog', { name: '同名项', exact: true })
  await expect(conflictDialog).toBeVisible({ timeout: 10_000 })
  await conflictDialog.getByRole('button', { name: '跳过' }).click()
  await expect(filePanel.getByTestId('tree-row-/etc/incoming.txt')).toHaveCount(1)

  await uploadedRow.click()
  await page.getByTestId('files-status-download').click()
  await expect
    .poll(async () => readFile(join(downloadDir, 'incoming.txt'), 'utf8').catch(() => ''), { timeout: 10_000 })
    .toBe('uploaded-by-e2e')

  // —— 拖拽上传：渲染进程只能拿到文件字节，走 uploadBytes 通路 ——
  await page.evaluate(() => {
    const transfer = new DataTransfer()
    transfer.items.add(new File(['dropped-by-e2e'], 'dropped.txt', { type: 'text/plain' }))
    const target = document.querySelector('[data-testid="files-tree"]')
    if (!target) throw new Error('missing files-tree')
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, dataTransfer: transfer }))
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: transfer }))
  })
  await expect(filePanel.getByTestId('tree-row-/etc/dropped.txt')).toBeVisible({ timeout: 10_000 })

  // —— 文件夹上传：右键 /var 入口，保留所选文件夹自身、层级与空目录 ——
  await filePanel.getByTestId('tree-row-/var').click({ button: 'right' })
  await expect(page.getByTestId('menu-upload')).toHaveText('上传文件…')
  await expect(page.getByTestId('menu-upload-folder')).toHaveText('上传文件夹…')
  await page.getByTestId('menu-upload-folder').click()
  const uploadedFolderRow = filePanel.getByTestId('tree-row-/var/incoming.txt')
  await expect(uploadedFolderRow).toBeVisible({ timeout: 10_000 })
  await expect(filePanel.getByTestId('files-action-notice')).toContainText('incoming.txt/linked')
  await expect(filePanel.getByTestId('tree-row-/var/incoming.txt/linked')).toHaveCount(0)
  await uploadedFolderRow.click()
  await expect(filePanel.getByTestId('tree-row-/var/incoming.txt/top.txt')).toBeVisible({ timeout: 10_000 })
  await filePanel.getByTestId('tree-row-/var/incoming.txt/nested').click()
  await expect(filePanel.getByTestId('tree-row-/var/incoming.txt/nested/deep.txt')).toBeVisible({
    timeout: 10_000,
  })
  await expect(filePanel.getByTestId('tree-row-/var/incoming.txt/nested/empty')).toBeVisible()

  // —— 状态条上传菜单 → 上传文件夹 → 与远端同名文件类型不同：禁用覆盖，重命名后可传 ——
  await filePanel.getByTestId('tree-row-/etc').click({ button: 'right' })
  await page.keyboard.press('Escape')
  await page.getByTestId('files-status-upload').click()
  await expect(page.getByTestId('files-upload-file')).toHaveText('上传文件…')
  await expect(page.getByTestId('files-upload-folder')).toHaveText('上传文件夹…')
  await page.getByTestId('files-upload-folder').click()
  const mismatchDialog = page.getByRole('dialog', { name: '同名项', exact: true })
  await expect(mismatchDialog).toBeVisible({ timeout: 10_000 })
  await expect(mismatchDialog.getByRole('button', { name: '覆盖' })).toBeDisabled()
  await expect(mismatchDialog.getByTestId('conflict-overwrite-disabled-hint')).toContainText('类型不同')
  await mismatchDialog.getByRole('button', { name: '重命名' }).click()
  await expect(filePanel.getByTestId('tree-row-/etc/incoming-1.txt')).toBeVisible({ timeout: 10_000 })
  await expect(filePanel.getByTestId('tree-row-/etc/incoming.txt')).toHaveCount(1)
  await expect(filePanel.getByTestId('files-action-notice')).toContainText('incoming-1.txt/linked')

  // —— 隐藏文件开关：从右键菜单切换（头部不再有开关按钮）——
  await filePanel.getByTestId('tree-row-/etc').click({ button: 'right' })
  await expect(page.getByTestId('menu-hidden')).toHaveText('显示隐藏文件')
  await page.keyboard.press('Escape')
  // —— 路径二：应用内新增主机，密码进系统密钥库；指纹已在 known_hosts 里，不再弹窗 ——
  await page.getByRole('button', { name: '主机' }).click()
  await dialog.getByLabel('地址').fill('127.0.0.1')
  await dialog.getByLabel('端口').fill(String(server.port))
  await dialog.getByLabel('用户').fill('tester')
  await dialog.getByLabel('密码', { exact: true }).fill('test-password')
  await dialog.getByRole('button', { name: '添加主机' }).click()

  const manualHost = dialog.getByRole('button', { name: /tester@127\.0\.0\.1/ })
  await expect(manualHost).toBeVisible({ timeout: 10_000 })
  await manualHost.click()

  await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole('dialog', { name: '输入密码' })).toHaveCount(0)

  // —— 路径三：连接意外断开后，在原标签内重连 ——
  server.dropConnections()
  await expect(page.locator('[data-status="closed"]')).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: '重连' }).click()
  await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })

  await app.close()
})
