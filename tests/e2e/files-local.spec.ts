import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'

/**
 * 本地文件面板的端到端验收：本地会话的启动目录来自 USERPROFILE/HOME，
 * 把它们指向临时目录，就能确定性地造出「本机」目录树而不碰真实家目录。
 */
async function launchApp(userData: string): Promise<ElectronApplication> {
  return electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      USERPROFILE: userData,
      HOME: userData,
      CMDPOWER_TEST_REMOVE_DELAY_MS: '600',
    },
  })
}

/** 活动面板：面板实例按数据源常挂载，只有当前活动的那个可访问。 */
function activePanel(page: Page) {
  return page.locator('[data-testid="files-pane"][aria-hidden="false"]')
}

test('本地会话显示本机目录树，右键只有重命名/删除且没有上传下载', async () => {
  test.setTimeout(120_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-files-local-'))
  const projectDir = join(userData, 'project-alpha')
  // 目录要在启动前建好：面板首帧就读取根，之后新增的条目要手动刷新才会出现。
  await mkdir(join(projectDir, 'src'), { recursive: true })
  await writeFile(join(projectDir, 'readme.md'), '# alpha\n', 'utf8')
  await writeFile(join(projectDir, '.hidden'), 'hidden', 'utf8')
  const outside = join(userData, 'linked-target')
  await mkdir(outside, { recursive: true })
  await writeFile(join(outside, 'keep.txt'), 'must-survive', 'utf8')
  await symlink(outside, join(projectDir, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  let app: ElectronApplication | undefined
  try {
    app = await launchApp(userData)
    const page = await app.firstWindow()
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })

    // 本地标签不再隐藏面板：根是会话启动目录（USERPROFILE 指向的临时目录）。
    await expect(activePanel(page)).toBeVisible({ timeout: 20_000 })
    await expect(activePanel(page).getByTestId(`tree-row-${projectDir}`)).toBeVisible()

    // 右键菜单：本机文件没有传输语义，只有重命名/删除等本机操作。
    await activePanel(page).getByTestId(`tree-row-${projectDir}`).click({ button: 'right' })
    await expect(page.getByTestId('menu-rename')).toBeVisible()
    await expect(page.getByTestId('menu-delete')).toBeVisible()
    await expect(page.getByTestId('menu-upload')).toHaveCount(0)
    await expect(page.getByTestId('menu-upload-folder')).toHaveCount(0)
    await expect(page.getByTestId('menu-download')).toHaveCount(0)

    // 底部状态条同样不出现上传/下载入口。
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('files-status-upload')).toHaveCount(0)
    await expect(page.getByTestId('files-status-download')).toHaveCount(0)

    // 头部五操作在本机源上同样可用：新建文件写的是真实本机文件。
    await activePanel(page).getByTestId(`tree-row-${projectDir}`).click()
    await expect(activePanel(page).getByTestId(`tree-row-${join(projectDir, 'src')}`)).toBeVisible()
    await activePanel(page).getByTestId(`tree-row-${join(projectDir, 'src')}`).click()
    await page.getByTestId('files-new-file').click()
    const newFileDialog = page.getByRole('dialog', { name: '新建文件' })
    await newFileDialog.getByLabel('文件名').fill('created.ts')
    await newFileDialog.getByRole('button', { name: '创建' }).click()
    await expect(activePanel(page).getByTestId(`tree-row-${join(projectDir, 'src', 'created.ts')}`)).toBeVisible({
      timeout: 10_000,
    })
    expect(await stat(join(projectDir, 'src', 'created.ts'))).toMatchObject({ size: 0 })

    // —— 递归删除本地非空目录：删除深层与隐藏项，但不跟随目录联接 ——
    const folderRow = activePanel(page).getByTestId(`tree-row-${projectDir}`)
    await folderRow.click({ button: 'right' })
    await page.getByTestId('menu-delete').click()
    const removeDialog = page.getByRole('dialog', { name: '删除目录' })
    await expect(removeDialog).toContainText(`将永久删除目录：${projectDir}`)
    await expect(removeDialog).toContainText('所有内容（包括隐藏项）')
    await expect(removeDialog).toContainText('此操作不可撤销')
    await removeDialog.getByRole('button', { name: '删除' }).click()
    await expect(activePanel(page).getByTestId('files-deleting')).toContainText(projectDir)
    await expect(activePanel(page).getByTestId('files-new-file')).toBeDisabled()
    await expect(activePanel(page).getByTestId('files-new-folder')).toBeDisabled()
    await folderRow.click({ button: 'right' })
    await expect(page.getByTestId('menu-delete')).toBeDisabled()
    await expect(page.getByTestId('menu-rename')).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(activePanel(page).getByTestId(`tree-row-${projectDir}`)).toHaveCount(0, { timeout: 10_000 })
    await expect(activePanel(page).getByTestId('files-action-notice')).toContainText(`已删除目录：${projectDir}`)
    await expect(activePanel(page).getByTestId('files-deleting')).toHaveCount(0)
    await expect(stat(projectDir)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('must-survive')
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true })
  }
})
