import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
    await panel.getByTestId('files-status-hidden').click()
    await expect(row('.hidden.txt')).toBeVisible()
    await row('.hidden.txt').click({ modifiers: ['Control'] })
    await expect(count).toHaveText('已选择 3 项')
    await panel.getByTestId('files-status-hidden').click()
    await expect(row('.hidden.txt')).toHaveCount(0)
    await expect(count).toHaveText('已选择 3 项')
    await panel.getByTestId('files-status-hidden').click()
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
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true })
  }
})

