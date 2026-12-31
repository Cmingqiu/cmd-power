import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'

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

type Workspace = {
  userData: string
  projectDir: string
  path: (name: string) => string
}

async function createWorkspace(): Promise<Workspace> {
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-files-multi-'))
  const projectDir = join(userData, 'project')
  await mkdir(join(projectDir, 'nested'), { recursive: true })
  await mkdir(join(projectDir, 'pair'), { recursive: true })
  await mkdir(join(projectDir, 'bulk'), { recursive: true })
  await writeFile(join(projectDir, 'nested', 'inner.txt'), 'inner', 'utf8')
  await writeFile(join(projectDir, 'pair', 'child.txt'), 'child', 'utf8')
  await writeFile(join(projectDir, 'bulk', 'one.txt'), 'one', 'utf8')
  for (const name of ['a.txt', 'b.txt', 'c.txt', 'keep.txt', 'z.txt', '.hidden.txt']) {
    await writeFile(join(projectDir, name), name, 'utf8')
  }
  return { userData, projectDir, path: (name) => join(projectDir, name) }
}

test('多选交互、选择保留与生命周期', async () => {
  test.setTimeout(180_000)
  const ws = await createWorkspace()
  const { projectDir, userData } = ws
  let app: ElectronApplication | undefined
  try {
    app = await launchApp(userData)
    const page = await app.firstWindow()
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    const panel = activePanel(page)
    const row = (name: string) => panel.getByTestId(`tree-row-${name === 'project' ? projectDir : ws.path(name)}`)
    const selectedNames = panel.locator('.file-tree .file-row--selected .file-row__name')
    const count = panel.getByTestId('files-selection-count')
    const tree = panel.getByTestId('files-tree')
    const hiddenToggle = panel.getByTestId('files-status-hidden')

    await expect(row('project')).toBeVisible({ timeout: 20_000 })
    await expect(tree).toHaveAttribute('aria-multiselectable', 'true')

    // 普通单击目录：展开并只选中它。
    await row('project').click()
    await expect(row('a.txt')).toBeVisible({ timeout: 10_000 })
    await expect(selectedNames).toHaveText(['project'])
    await expect(count).toHaveCount(0)

    // 普通单击文件只选中该文件；Ctrl 切换；Shift 范围替换。
    await row('a.txt').click()
    await expect(selectedNames).toHaveText(['a.txt'])
    await expect(row('a.txt').locator('xpath=..')).toHaveAttribute('aria-selected', 'true')
    await expect(count).toHaveCount(0)

    await row('b.txt').click({ modifiers: ['Control'] })
    await expect(count).toHaveText('已选择 2 项')
    await row('c.txt').click({ modifiers: ['Control'] })
    await expect(count).toHaveText('已选择 3 项')
    await expect(selectedNames).toHaveText(['a.txt', 'b.txt', 'c.txt'])
    await expect(row('c.txt').locator('xpath=..')).toHaveAttribute('aria-selected', 'true')

    await row('b.txt').click({ modifiers: ['Control'] })
    await expect(count).toHaveText('已选择 2 项')
    await expect(selectedNames).toHaveText(['a.txt', 'c.txt'])
    await row('b.txt').click({ modifiers: ['Control'] })
    await expect(count).toHaveText('已选择 3 项')

    await row('c.txt').click({ modifiers: ['Shift'] })
    await expect(selectedNames).toHaveText(['b.txt', 'c.txt'])
    await expect(count).toHaveText('已选择 2 项')

    await row('z.txt').click({ modifiers: ['Shift'] })
    await expect(selectedNames).toHaveText(['b.txt', 'c.txt', 'keep.txt', 'z.txt'])
    await expect(count).toHaveText('已选择 4 项')

    // Ctrl 点目录只切换选中，不展开。
    await row('nested').click({ modifiers: ['Control'] })
    await expect(row('nested/inner.txt')).toHaveCount(0)
    await expect(count).toHaveText('已选择 5 项')

    // 普通单击目录：单选它并展开。
    await row('nested').click()
    await expect(row('nested/inner.txt')).toBeVisible({ timeout: 10_000 })
    await expect(selectedNames).toHaveText(['nested'])
    await row('nested/inner.txt').click({ modifiers: ['Control'] })
    await expect(count).toHaveText('已选择 2 项')

    // 隐藏文件切换保留选择，重新显示后高亮仍在。
    await expect(hiddenToggle).toHaveAttribute('aria-pressed', 'false')
    await hiddenToggle.click()
    await expect(hiddenToggle).toHaveAttribute('aria-pressed', 'true')
    await expect(row('.hidden.txt')).toBeVisible()
    await row('.hidden.txt').click({ modifiers: ['Control'] })
    await expect(count).toHaveText('已选择 3 项')
    await hiddenToggle.click()
    await expect(hiddenToggle).toHaveAttribute('aria-pressed', 'false')
    await expect(row('.hidden.txt')).toHaveCount(0)
    await expect(count).toHaveText('已选择 3 项')
    await hiddenToggle.click()
    await expect(row('.hidden.txt')).toBeVisible()
    await expect(row('.hidden.txt')).toHaveClass(/file-row--selected/)

    // 全部折叠也不清选择；锚点不可见时 Shift 退化为普通单击并重设锚点。
    await panel.getByTestId('files-collapse-all').click()
    await expect(row('nested/inner.txt')).toHaveCount(0)
    await expect(count).toHaveText('已选择 3 项')
    await row('project').click({ modifiers: ['Shift'] })
    await expect(row('a.txt')).toBeVisible({ timeout: 10_000 })
    await expect(selectedNames).toHaveText(['project'])
    await expect(count).toHaveCount(0)

    // 搜索结果视图替换树时不丢选择；关闭后恢复。
    await row('a.txt').click()
    await row('b.txt').click({ modifiers: ['Control'] })
    await expect(count).toHaveText('已选择 2 项')
    await panel.getByTestId('files-search').click()
    await panel.getByTestId('files-search-input').fill('a')
    await panel.getByTestId('files-search-input').press('Enter')
    await expect(panel.getByTestId('files-search-status')).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
    await expect(count).toHaveText('已选择 2 项')
    await panel.getByTestId('files-search-close').click()
    await expect(selectedNames).toHaveText(['a.txt', 'b.txt'])

    // 刷新只移除确认不存在的已选项。
    await rm(ws.path('b.txt'))
    await panel.getByTestId('files-refresh').click()
    await expect(row('b.txt')).toHaveCount(0, { timeout: 10_000 })
    await expect(selectedNames).toHaveText(['a.txt'])
    await expect(count).toHaveCount(0)

    // 重命名后选择与锚点跟随新路径。
    await row('keep.txt').click()
    await row('keep.txt').click({ button: 'right' })
    await expect(page.getByTestId('menu-rename')).toBeEnabled()
    await page.getByTestId('menu-rename').click()
    const renameDialog = page.getByRole('dialog', { name: '重命名' })
    await renameDialog.getByLabel('新名称').fill('kept.txt')
    await renameDialog.getByRole('button', { name: '保存' }).click()
    await expect(row('kept.txt')).toBeVisible({ timeout: 10_000 })
    await expect(row('keep.txt')).toHaveCount(0)
    await expect(selectedNames).toHaveText(['kept.txt'])
    await expect(row('kept.txt')).toHaveClass(/file-row--selected/)
    await row('z.txt').click({ modifiers: ['Shift'] })
    await expect(selectedNames).toHaveText(['kept.txt', 'z.txt'])

    // 多选时按锚点定新建落点：锚点行被隐藏后，仍落到隐藏锚点的父目录而不是根。
    await row('a.txt').click()
    await row('.hidden.txt').click({ modifiers: ['Control'] })
    await expect(count).toHaveText('已选择 2 项')
    await hiddenToggle.click()
    await expect(row('.hidden.txt')).toHaveCount(0)
    await expect(count).toHaveText('已选择 2 项')
    await panel.getByTestId('files-new-file').click()
    const newFileDialog = page.getByRole('dialog', { name: '新建文件' })
    await newFileDialog.getByLabel('文件名').fill('anchor-child.txt')
    await newFileDialog.getByRole('button', { name: '创建' }).click()
    await expect(row('anchor-child.txt')).toBeVisible({ timeout: 10_000 })
    await expect(count).toHaveText('已选择 2 项')
    expect((await stat(ws.path('anchor-child.txt'))).isFile()).toBe(true)
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('多选右键批量删除：目标归一、确认、进度与成功收尾', async () => {
  test.setTimeout(180_000)
  const ws = await createWorkspace()
  const { projectDir, userData } = ws
  let app: ElectronApplication | undefined
  try {
    app = await launchApp(userData)
    const page = await app.firstWindow()
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    const panel = activePanel(page)
    const row = (name: string) => panel.getByTestId(`tree-row-${name === 'project' ? projectDir : ws.path(name)}`)
    const selectedNames = panel.locator('.file-tree .file-row--selected .file-row__name')
    const count = panel.getByTestId('files-selection-count')
    const deleting = panel.getByTestId('files-deleting')

    await expect(row('project')).toBeVisible({ timeout: 20_000 })
    await row('project').click()
    await expect(row('pair')).toBeVisible({ timeout: 10_000 })

    // 目录与后代同选 → 归一成一个删除目标；确认框只列目录本身。
    await row('pair').click()
    await expect(row('pair/child.txt')).toBeVisible({ timeout: 10_000 })
    await row('pair/child.txt').click({ modifiers: ['Control'] })
    await expect(count).toHaveText('已选择 2 项')
    await row('pair').click({ button: 'right' })
    await expect(page.getByTestId('menu-delete')).toHaveText('删除 1 项')
    await expect(page.getByTestId('menu-rename')).toBeDisabled()
    await page.getByTestId('menu-delete').click()
    const oneDialog = page.getByRole('dialog', { name: '删除 1 项' })
    await expect(oneDialog).toBeVisible()
    await expect(oneDialog.getByTestId('files-delete-paths').locator('li')).toHaveText([ws.path('pair')])
    await expect(oneDialog).toContainText('其中目录及其中的所有内容（包括隐藏项）将一并永久删除，此操作不可撤销')
    await oneDialog.getByRole('button', { name: '取消' }).click()
    await expect(oneDialog).toHaveCount(0)
    await expect(count).toHaveText('已选择 2 项')
    expect((await stat(ws.path('pair'))).isDirectory()).toBe(true)

    await row('pair').click({ button: 'right' })
    await expect(page.getByTestId('menu-delete')).toHaveText('删除 1 项')
    await page.getByTestId('menu-delete').click()
    const oneAgain = page.getByRole('dialog', { name: '删除 1 项' })
    await oneAgain.getByRole('button', { name: '删除' }).click()
    await expect(deleting).toContainText(`正在删除 1/1：${ws.path('pair')}…`)
    await expect(panel.getByTestId('files-new-file')).toBeDisabled()
    await expect(panel.getByTestId('files-new-folder')).toBeDisabled()
    await expect(row('pair')).toHaveCount(0, { timeout: 10_000 })
    await expect(row('pair/child.txt')).toHaveCount(0)
    await expect(deleting).toHaveCount(0)
    await expect(panel.getByTestId('files-action-notice')).toHaveText('已删除 1 项')
    await expect(panel.locator('.file-tree .file-row--selected')).toHaveCount(0)
    await expect(count).toHaveCount(0)
    await expect(stat(ws.path('pair'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(panel.getByTestId('files-new-file')).toBeEnabled()
    await expect(panel.getByTestId('files-new-folder')).toBeEnabled()

    // 三个目标（目录 + 两个文件）按树序删除；进行中显示 i/N 且锁住修改入口。
    await row('a.txt').click()
    await row('b.txt').click({ modifiers: ['Control'] })
    await row('nested').click({ modifiers: ['Control'] })
    await expect(count).toHaveText('已选择 3 项')
    await expect(row('nested/inner.txt')).toHaveCount(0)
    await row('b.txt').click({ button: 'right' })
    await expect(selectedNames).toHaveText(['nested', 'a.txt', 'b.txt'])
    await expect(page.getByTestId('menu-delete')).toHaveText('删除 3 项')
    await expect(page.getByTestId('menu-rename')).toBeDisabled()
    await expect(page.getByTestId('menu-new-folder')).toBeEnabled()
    await expect(panel.getByTestId('files-new-file')).toBeEnabled()
    await expect(panel.getByTestId('files-new-folder')).toBeEnabled()
    await page.getByTestId('menu-delete').click()
    const threeDialog = page.getByRole('dialog', { name: '删除 3 项' })
    await expect(threeDialog).toBeVisible()
    await expect(threeDialog.getByTestId('files-delete-paths').locator('li')).toHaveText([
      ws.path('nested'),
      ws.path('a.txt'),
      ws.path('b.txt'),
    ])
    await expect(threeDialog).toContainText('此操作不可撤销')
    await threeDialog.getByRole('button', { name: '删除' }).click()
    await expect(deleting).toContainText(`正在删除 1/3：${ws.path('nested')}…`)
    await expect(panel.getByTestId('files-new-file')).toBeDisabled()
    await expect(panel.getByTestId('files-new-folder')).toBeDisabled()
    // 删除中允许改选择；全部成功结束后选择仍必须收敛为空。
    await row('c.txt').click()
    await expect(deleting).toContainText(`正在删除 2/3：${ws.path('a.txt')}…`, { timeout: 10_000 })
    await expect(deleting).toContainText(`正在删除 3/3：${ws.path('b.txt')}…`, { timeout: 10_000 })
    await expect(row('nested')).toHaveCount(0, { timeout: 10_000 })
    await expect(row('a.txt')).toHaveCount(0)
    await expect(row('b.txt')).toHaveCount(0)
    await expect(deleting).toHaveCount(0)
    await expect(panel.getByTestId('files-action-notice')).toHaveText('已删除 3 项')
    await expect(panel.locator('.file-tree .file-row--selected')).toHaveCount(0)
    await expect(count).toHaveCount(0)
    await expect(stat(ws.path('nested'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(row('c.txt')).toBeVisible()
    await expect(row('keep.txt')).toBeVisible()
    await expect(panel.getByTestId('files-new-file')).toBeEnabled()

    // 右键未选中的行先把选择收起为它；已选状态/数量随之消失。
    await row('c.txt').click()
    await row('keep.txt').click({ modifiers: ['Control'] })
    await expect(count).toHaveText('已选择 2 项')
    await row('z.txt').click({ button: 'right' })
    await expect(selectedNames).toHaveText(['z.txt'])
    await expect(count).toHaveCount(0)
    await expect(page.getByTestId('menu-delete')).toHaveText('删除')
    await expect(page.getByTestId('menu-rename')).toBeEnabled()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('menu-delete')).toHaveCount(0)

    // 右键空白不改选择且没有删除项；左键空白清空选择。
    await row('c.txt').click()
    await row('keep.txt').click({ modifiers: ['Control'] })
    await expect(count).toHaveText('已选择 2 项')
    const box = await panel.getByTestId('files-tree').boundingBox()
    if (!box) throw new Error('找不到文件树边界')
    const blankX = Math.round(box.x + box.width - 12)
    const blankY = Math.round(box.y + box.height - 8)
    await page.mouse.click(blankX, blankY, { button: 'right' })
    await expect(page.getByTestId('menu-hidden')).toBeVisible()
    await expect(page.getByTestId('menu-delete')).toHaveCount(0)
    await expect(count).toHaveText('已选择 2 项')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('menu-hidden')).toHaveCount(0)
    await page.mouse.click(blankX, blankY)
    await expect(panel.locator('.file-tree .file-row--selected')).toHaveCount(0)
    await expect(count).toHaveCount(0)
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true })
  }
})
