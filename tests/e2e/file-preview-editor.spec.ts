import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { startTestSshServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'
import { selectTheme } from '../helpers/theme-harness'

async function launch(userData: string): Promise<ElectronApplication> {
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

function activePanel(page: Page) {
  return page.locator('[data-testid="files-pane"][aria-hidden="false"]')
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

test('本地目录树双击文本文件打开只读预览，单击只选中', async () => {
  test.setTimeout(120_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-file-preview-'))
  const filePath = join(userData, 'notes.md')
  const folderPath = join(userData, 'folder')
  await mkdir(folderPath)
  const content = '# 标题\n\n第一行\n<script>window.__fileDialogExecuted = true</script>\n\t保留缩进与空行\n'
  await writeFile(filePath, content, 'utf8')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    const row = activePanel(page).getByTestId(`tree-row-${filePath}`)
    await expect(row).toBeVisible({ timeout: 20_000 })
    // 双击目录不打开文件弹框，也不改变目录仍由单击负责展开 / 折叠的语义。
    await activePanel(page).getByTestId(`tree-row-${folderPath}`).dblclick()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(row).toBeVisible()

    const dialog = page.getByRole('dialog', { name: 'notes.md' })
    await row.click()
    await expect(row.locator('..')).toHaveAttribute('aria-selected', 'true')
    await expect(dialog).toHaveCount(0)

    await row.dblclick()
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText(filePath, { exact: true })).toBeVisible()
    await expect(dialog.locator('pre')).toHaveText(content)
    await expect(dialog.locator('script')).toHaveCount(0)
    expect(
      await page.evaluate(() => (window as unknown as { __fileDialogExecuted?: boolean }).__fileDialogExecuted),
    ).toBeUndefined()
    await expect(dialog.getByRole('textbox')).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: '编辑' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: '保存' })).toHaveCount(0)

    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(row.locator('..')).toHaveAttribute('aria-selected', 'true')
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('本地文本从只读预览进入编辑并保存：BOM 与 CRLF 原样保留，成功返回预览', async () => {
  test.setTimeout(120_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-file-save-'))
  const filePath = join(userData, 'windows.md')
  const originalText = '第一行\n第二行'
  await writeFile(filePath, `\uFEFF${originalText.replace(/\n/g, '\r\n')}`, 'utf8')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    const row = activePanel(page).getByTestId(`tree-row-${filePath}`)
    await expect(row).toBeVisible({ timeout: 20_000 })
    await row.dblclick()

    const dialog = page.getByRole('dialog', { name: 'windows.md' })
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('pre')).toHaveText(originalText)
    const edit = dialog.getByRole('button', { name: '编辑', exact: true })
    await expect(edit).toBeEnabled()
    await edit.click()

    const editor = dialog.getByRole('textbox', { name: '文件内容' })
    await expect(editor).toBeVisible()
    await expect(editor).toBeFocused()
    await expect(editor).toHaveValue(originalText)
    const save = dialog.getByRole('button', { name: '保存', exact: true })
    await expect(save).toBeDisabled()

    const changedText = '第一行\n修改后的第二行'
    await editor.fill(changedText)
    await expect(save).toBeEnabled()
    await save.click()

    await expect(dialog.locator('pre')).toHaveText(changedText)
    await expect(dialog.getByRole('textbox')).toHaveCount(0)
    await expect(dialog.getByRole('status')).toHaveText('已保存')
    expect(await readFile(filePath, 'utf8')).toBe(`\uFEFF${changedText.replace(/\n/g, '\r\n')}`)
    const savedBytes = Buffer.byteLength(`\uFEFF${changedText.replace(/\n/g, '\r\n')}`, 'utf8')
    await expect(row).toContainText(`${savedBytes} B`)
    await expect(row).toBeVisible()
    await expect(row.locator('..')).toHaveAttribute('aria-selected', 'true')

    // 已保存的内容不再是草稿，关闭不再询问。
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(dialog).toHaveCount(0)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('未保存改动在关闭与返回预览前确认；继续编辑不丢字，改回原文不算脏，放弃不写盘', async () => {
  test.setTimeout(120_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-file-guard-'))
  const filePath = join(userData, 'guard.txt')
  await writeFile(filePath, 'original\n', 'utf8')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    const row = activePanel(page).getByTestId(`tree-row-${filePath}`)
    await expect(row).toBeVisible({ timeout: 20_000 })
    await row.dblclick()
    let dialog = page.getByRole('dialog', { name: 'guard.txt' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: '编辑', exact: true }).click()
    const editor = dialog.getByRole('textbox', { name: '文件内容' })
    await editor.fill('changed\n')

    // Esc 关闭的是最上层确认，返回后草稿完全保留。
    await page.keyboard.press('Escape')
    const confirm = page.getByRole('dialog', { name: '放弃未保存的修改？' })
    await expect(confirm).toBeVisible()
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(confirm).toHaveCount(0)
    await expect(editor).toHaveValue('changed\n')

    // 头部 × 与底部返回预览都走同一确认；选继续编辑不丢字。
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(confirm).toBeVisible()
    await confirm.getByRole('button', { name: '继续编辑' }).click()
    await expect(confirm).toHaveCount(0)
    await expect(editor).toHaveValue('changed\n')
    await dialog.getByRole('button', { name: '返回预览' }).click()
    await expect(confirm).toBeVisible()
    await confirm.getByRole('button', { name: '继续编辑' }).click()
    await expect(editor).toHaveValue('changed\n')

    // 明确放弃才回预览，磁盘仍是旧内容。
    await dialog.getByRole('button', { name: '返回预览' }).click()
    await confirm.getByRole('button', { name: '放弃修改' }).click()
    await expect(confirm).toHaveCount(0)
    await expect(dialog.getByRole('textbox')).toHaveCount(0)
    await expect(dialog.locator('pre')).toHaveText('original\n')
    expect(await readFile(filePath, 'utf8')).toBe('original\n')

    // 从头部 × 离开时明确放弃，才真正关闭弹框且不写入。
    await dialog.getByRole('button', { name: '编辑', exact: true }).click()
    await editor.fill('changed again\n')
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await confirm.getByRole('button', { name: '放弃修改' }).click()
    await expect(confirm).toHaveCount(0)
    await expect(dialog).toHaveCount(0)
    expect(await readFile(filePath, 'utf8')).toBe('original\n')

    // 改回基线后未保存标记消失，关闭不再询问。
    await row.dblclick()
    dialog = page.getByRole('dialog', { name: 'guard.txt' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: '编辑', exact: true }).click()
    await editor.fill('changed\n')
    await editor.fill('original\n')
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(confirm).toHaveCount(0)
    expect(await readFile(filePath, 'utf8')).toBe('original\n')
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('图片只读预览；非 UTF-8、二进制、PDF 与超大文本明确拒绝而不显示编辑入口', async () => {
  test.setTimeout(120_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-file-kinds-'))
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const pngBytes = Buffer.from(png, 'base64')
  await writeFile(join(userData, 'pixel.png'), pngBytes)
  await writeFile(join(userData, 'broken.png'), Buffer.concat([pngBytes.subarray(0, 8), Buffer.from('broken')]))
  const hugePng = Buffer.alloc(10 * 1024 * 1024 + 1)
  pngBytes.copy(hugePng)
  await writeFile(join(userData, 'huge.png'), hugePng)
  await writeFile(join(userData, 'binary.dat'), Buffer.from([0x00, 0x01, 0x02, 0x03, 0xff]))
  await writeFile(join(userData, 'gbk.txt'), Buffer.from([0xc3, 0x28, 0xba, 0xc3, 0xd7, 0xd6]))
  await writeFile(join(userData, 'plain.pdf'), '%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'ascii')
  await writeFile(join(userData, 'too-big.txt'), 'a'.repeat(1024 * 1024 + 1), 'utf8')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    const panel = activePanel(page)
    const open = async (name: string) => {
      const row = panel.getByTestId(`tree-row-${join(userData, name)}`)
      await expect(row).toBeVisible({ timeout: 20_000 })
      await row.dblclick()
      const dialog = page.getByRole('dialog', { name })
      await expect(dialog).toBeVisible()
      return dialog
    }

    await page.evaluate(() => {
      const store = window as unknown as { __revokedBlobUrls: string[] }
      store.__revokedBlobUrls = []
      const original = URL.revokeObjectURL.bind(URL)
      URL.revokeObjectURL = (url: string) => {
        store.__revokedBlobUrls.push(url)
        original(url)
      }
    })
    const imageDialog = await open('pixel.png')
    const image = imageDialog.getByRole('img', { name: 'pixel.png' })
    await expect(image).toBeVisible()
    await expect.poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(1)
    const blobUrl = await image.getAttribute('src')
    await expect(imageDialog.getByRole('button', { name: '编辑', exact: true })).toHaveCount(0)
    await expect(imageDialog.getByRole('button', { name: '保存', exact: true })).toHaveCount(0)
    await imageDialog.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(imageDialog).toHaveCount(0)
    await expect
      .poll(() =>
        page.evaluate(
          (url) => (window as unknown as { __revokedBlobUrls: string[] }).__revokedBlobUrls.includes(url ?? ''),
          blobUrl,
        ),
      )
      .toBe(true)

    const brokenDialog = await open('broken.png')
    await expect(brokenDialog.getByRole('alert')).toContainText('图片无法显示')
    await expect(brokenDialog.getByRole('button', { name: '编辑', exact: true })).toHaveCount(0)
    await brokenDialog.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(brokenDialog).toHaveCount(0)

    for (const name of ['binary.dat', 'gbk.txt', 'plain.pdf', 'too-big.txt', 'huge.png']) {
      const dialog = await open(name)
      const alert = dialog.getByRole('alert')
      await expect(alert).toBeVisible()
      if (name === 'too-big.txt' || name === 'huge.png') await expect(alert).toContainText('文件过大')
      else await expect(alert).toContainText('暂不支持预览')
      await expect(dialog.locator('pre')).toHaveCount(0)
      await expect(dialog.getByRole('textbox')).toHaveCount(0)
      await expect(dialog.getByRole('button', { name: '编辑', exact: true })).toHaveCount(0)
      await dialog.getByRole('button', { name: '关闭', exact: true }).click()
      await expect(dialog).toHaveCount(0)
    }
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('空文件可进入编辑并保存为 LF 文本', async () => {
  test.setTimeout(120_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-file-empty-'))
  const filePath = join(userData, 'empty.txt')
  await writeFile(filePath, '', 'utf8')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    const row = activePanel(page).getByTestId(`tree-row-${filePath}`)
    await expect(row).toBeVisible({ timeout: 20_000 })
    await row.dblclick()
    const dialog = page.getByRole('dialog', { name: 'empty.txt' })
    await expect(dialog.getByText('文件为空', { exact: true })).toBeVisible()
    await expect(dialog.locator('pre')).toHaveCount(0)
    await dialog.getByRole('button', { name: '编辑', exact: true }).click()
    const editor = dialog.getByRole('textbox', { name: '文件内容' })
    await expect(editor).toHaveValue('')
    await editor.fill('新内容\n第二行')
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await expect(dialog.locator('pre')).toHaveText('新内容\n第二行')
    expect(await readFile(filePath, 'utf8')).toBe('新内容\n第二行')
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('保存失败保留草稿并可重试；超过文本上限的保存被拒且不覆盖原文件', async () => {
  test.setTimeout(120_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-file-recover-'))
  const filePath = join(userData, 'recover.txt')
  const movedPath = join(userData, 'recover.moved')
  await writeFile(filePath, 'before\n', 'utf8')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    const row = activePanel(page).getByTestId(`tree-row-${filePath}`)
    await expect(row).toBeVisible({ timeout: 20_000 })
    await row.dblclick()
    const dialog = page.getByRole('dialog', { name: 'recover.txt' })
    await dialog.getByRole('button', { name: '编辑', exact: true }).click()
    const editor = dialog.getByRole('textbox', { name: '文件内容' })
    await editor.fill('after\n')

    // 目标暂时被移走：保存必须失败并保留输入，不能默默重建或清空草稿。
    await rename(filePath, movedPath)
    const save = dialog.getByRole('button', { name: '保存', exact: true })
    await save.click()
    const failure = dialog.getByRole('alert')
    await expect(failure).toContainText('保存失败')
    await expect(failure).toContainText('不存在')
    await expect(failure).toContainText('E_LOCALFS_MISSING')
    await expect(editor).toHaveValue('after\n')
    await expect(save).toBeEnabled()
    await expect(dialog.locator('pre')).toHaveCount(0)
    expect(await readFile(movedPath, 'utf8')).toBe('before\n')

    // 原路径恢复后可直接重试成功。
    await rename(movedPath, filePath)
    await save.click()
    await expect(dialog.locator('pre')).toHaveText('after\n')
    await expect(dialog.getByRole('status')).toHaveText('已保存')
    expect(await readFile(filePath, 'utf8')).toBe('after\n')

    // 编辑内容超过 1 MiB：保存失败但草稿完整保留，磁盘仍是上次成功内容。
    await dialog.getByRole('button', { name: '编辑', exact: true }).click()
    const huge = 'b'.repeat(1024 * 1024 + 1)
    await editor.fill(huge)
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    const tooLarge = dialog.getByRole('alert')
    await expect(tooLarge).toContainText('保存失败')
    await expect(tooLarge).toContainText('文件过大')
    await expect(editor).toHaveValue(huge)
    await expect(dialog.getByRole('button', { name: '保存', exact: true })).toBeEnabled()
    expect(await readFile(filePath, 'utf8')).toBe('after\n')
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('SSH 远端文件双击预览、编辑并覆盖保存到同一远端路径', async () => {
  test.setTimeout(180_000)
  const vfs = new VirtualFs({ '/etc': 'dir' }, { writeDelayMs: 1200 })
  vfs.write('/remote.md', Buffer.from('\uFEFF远端第一行\r\n第二行', 'utf8'))
  const server = await startTestSshServer({ sftp: vfs })
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-file-remote-'))
  await mkdir(join(userData, '.ssh'), { recursive: true })
  await writeFile(
    join(userData, '.ssh', 'config'),
    ['Host remote-editor', '  HostName 127.0.0.1', `  Port ${server.port}`, '  User tester', ''].join('\n'),
    'utf8',
  )
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await connect(page, 'remote-editor')
    const row = activePanel(page).getByTestId('tree-row-/remote.md')
    await expect(row).toBeVisible({ timeout: 20_000 })
    await row.dblclick()

    const dialog = page.getByRole('dialog', { name: 'remote.md' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('/remote.md', { exact: true })).toBeVisible()
    await expect(dialog.locator('pre')).toHaveText('远端第一行\n第二行')
    await dialog.getByRole('button', { name: '编辑', exact: true }).click()
    await dialog.getByRole('textbox', { name: '文件内容' }).fill('远端第一行\n远端修改后的第二行')
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    const pending = dialog.getByRole('button', { name: '保存中…' })
    await expect(pending).toBeVisible()
    await expect(pending).toBeDisabled()
    await expect(dialog.getByRole('button', { name: '返回预览' })).toBeDisabled()
    const headerClose = dialog.getByRole('button', { name: '关闭', exact: true })
    await expect(headerClose).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()
    await expect(page.getByRole('dialog', { name: '放弃未保存的修改？' })).toHaveCount(0)
    await expect(dialog.locator('pre')).toHaveText('远端第一行\n远端修改后的第二行', { timeout: 15_000 })
    await expect(dialog.getByRole('status')).toHaveText('已保存')
    await expect(headerClose).toBeEnabled()
    expect(vfs.read('/remote.md').toString('utf8')).toBe('\uFEFF远端第一行\r\n远端修改后的第二行')
  } finally {
    await app.close()
    await server.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('浅色主题与最小窗口下文件弹框完整可达，长内容只在正文区滚动', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-file-layout-'))
  const filePath = join(userData, 'long.txt')
  const longLines = [
    `超长行 ${'x'.repeat(260)}`,
    ...Array.from({ length: 160 }, (_, index) => `第 ${index + 1} 行`),
  ].join('\n')
  await writeFile(filePath, longLines, 'utf8')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    const row = activePanel(page).getByTestId(`tree-row-${filePath}`)
    await expect(row).toBeVisible({ timeout: 20_000 })
    await selectTheme(page, 'light', { close: true })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(960, 640))
    await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([960, 640])

    await row.dblclick()
    const dialog = page.getByRole('dialog', { name: 'long.txt' })
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('pre')).toHaveText(longLines)
    const panel = dialog.locator('.dialog')
    expect(await panel.evaluate((element) => getComputedStyle(element).backgroundImage)).toContain('rgb(252, 253, 252)')
    expect(await dialog.locator('pre').evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
      'rgb(241, 245, 243)',
    )

    await dialog.getByRole('button', { name: '编辑', exact: true }).click()
    const editor = dialog.getByRole('textbox', { name: '文件内容' })
    const header = dialog.locator('.dialog__header')
    const footer = dialog.locator('.dialog__footer')
    const before = await boxes([panel, header, footer, dialog.getByRole('button', { name: '保存', exact: true })])
    const scrollable = await editor.evaluate(
      (element) => {
        element.scrollTop = element.scrollHeight
        return { scrollTop: element.scrollTop, vertical: element.scrollHeight > element.clientHeight, horizontal: element.scrollWidth > element.clientWidth, background: getComputedStyle(element).backgroundColor }
      },
    )
    expect(scrollable.scrollTop).toBeGreaterThan(0)
    expect(scrollable.vertical).toBe(true)
    expect(scrollable.horizontal).toBe(true)
    expect(scrollable.background).toBe('rgb(241, 245, 243)')
    expect(await boxes([panel, header, footer, dialog.getByRole('button', { name: '保存', exact: true })])).toEqual(before)
    for (const box of before) {
      if (!box) throw new Error('弹框部件没有 boundingBox')
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(960)
      expect(box.y + box.height).toBeLessThanOrEqual(640)
    }
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

async function boxes(locators: Locator[]) {
  return await Promise.all(locators.map((locator) => locator.boundingBox()))
}

test('读取中允许关闭文件弹框，晚到的远端结果不会重新打开或覆盖界面', async () => {
  test.setTimeout(180_000)
  const server = await startTestSshServer({
    sftp: new VirtualFs({ '/slow.txt': 'late content\n' }, { readDelayMs: 900 }),
  })
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-file-late-'))
  await mkdir(join(userData, '.ssh'), { recursive: true })
  await writeFile(
    join(userData, '.ssh', 'config'),
    ['Host slow-editor', '  HostName 127.0.0.1', `  Port ${server.port}`, '  User tester', ''].join('\n'),
    'utf8',
  )
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await connect(page, 'slow-editor')
    const row = activePanel(page).getByTestId('tree-row-/slow.txt')
    await expect(row).toBeVisible({ timeout: 20_000 })
    await row.dblclick()
    const dialog = page.getByRole('dialog', { name: 'slow.txt' })
    await expect(dialog.getByRole('status')).toHaveText('正在读取…')
    await dialog.getByRole('button', { name: '关闭文件' }).click()
    await expect(dialog).toHaveCount(0)
    await page.waitForTimeout(1200)
    await expect(dialog).toHaveCount(0)
  } finally {
    await app.close()
    await server.close()
    await rm(userData, { recursive: true, force: true })
  }
})
