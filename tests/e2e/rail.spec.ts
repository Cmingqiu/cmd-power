import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'

/** 会话栏只依赖本地终端：这里不起 SSH fixture，验证布局、分组、折叠与持久化即可。 */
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

function rail(page: Page) {
  return page.getByTestId('rail')
}

function workspaceBox(page: Page) {
  return page.locator('main.workspace')
}

async function savedSettings(userData: string): Promise<{
  sidebarCollapsed?: boolean
  collapsedGroups?: Record<string, boolean>
}> {
  try {
    return JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8')) as {
      sidebarCollapsed?: boolean
      collapsedGroups?: Record<string, boolean>
    }
  } catch {
    return {}
  }
}

async function openNewSession(page: Page) {
  await page.getByTestId('rail-new').click()
  const dialog = page.getByRole('dialog', { name: '主机管理' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function newLocalSession(page: Page, group: string): Promise<void> {
  const dialog = await openNewSession(page)
  await dialog.getByLabel('分组').fill(group)
  await dialog.getByRole('button', { name: '本地终端' }).click()
}

async function groupTop(page: Page, testId: string): Promise<number> {
  const box = await page.getByTestId(testId).boundingBox()
  if (!box) throw new Error(`${testId} 没有 boundingBox`)
  return box.y
}

test('会话栏：分组聚合、独立折叠、收起展开与状态持久化', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-rail-'))

  let app = await launch(userData)
  try {
    const page = await app.firstWindow()
    const bar = rail(page)
    await expect(bar).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('brand-lockup')).toBeVisible()
    await expect(page.getByRole('tablist', { name: '会话' }).getByRole('tab')).toHaveCount(1)
    await expect(page.getByTestId('group-Local')).toContainText('1')

    // —— 布局：会话栏在左，终端在右；品牌锁版与新建按钮都在栏顶 ——
    const barBox = await bar.boundingBox()
    const workspace = await workspaceBox(page).boundingBox()
    if (!barBox || !workspace) throw new Error('布局盒子缺失')
    expect(barBox.x).toBeLessThan(workspace.x)
    const newBox = await page.getByTestId('rail-new').boundingBox()
    if (!newBox) throw new Error('新建按钮没有 boundingBox')
    expect(newBox.y).toBeLessThan(barBox.y + 52)

    // —— 分组聚合：已有分组计数累加，新分组排在末尾 ——
    await newLocalSession(page, 'Frontend')
    await newLocalSession(page, 'Frontend')
    await newLocalSession(page, 'Backend')
    await expect(page.getByTestId('group-Local')).toContainText('1')
    await expect(page.getByTestId('group-Frontend')).toContainText('2')
    await expect(page.getByTestId('group-Backend')).toContainText('1')
    expect(await groupTop(page, 'group-Local')).toBeLessThan(await groupTop(page, 'group-Frontend'))
    expect(await groupTop(page, 'group-Frontend')).toBeLessThan(await groupTop(page, 'group-Backend'))

    // —— 分组独立折叠：折叠 Frontend 不影响 Local / Backend ——
    await page.getByTestId('group-Frontend').click()
    await expect(page.getByTestId('group-Frontend')).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByTestId('tab-本地终端 (2)')).toBeHidden()
    await expect(page.getByTestId('tab-本地终端 (3)')).toBeHidden()
    await expect(page.getByTestId('group-Frontend')).toContainText('2')
    await expect(page.getByTestId('tab-本地终端')).toBeVisible()

    await page.getByTestId('group-Local').click()
    await expect(page.getByTestId('tab-本地终端')).toBeHidden()
    await expect(page.getByTestId('tab-本地终端 (4)')).toBeVisible()

    // 再展开 Frontend：Local 仍折叠，说明两个分组互不影响。
    await page.getByTestId('group-Frontend').click()
    await expect(page.getByTestId('tab-本地终端 (2)')).toBeVisible()
    await expect(page.getByTestId('tab-本地终端')).toBeHidden()

    // —— 关闭分组最后一个会话：空分组自动消失 ——
    await page.getByRole('button', { name: '关闭 本地终端 (4)' }).click()
    await expect(page.getByTestId('group-Backend')).toHaveCount(0)

    // —— 折叠状态落盘 ——
    await expect
      .poll(async () => (await savedSettings(userData)).collapsedGroups?.Local, { timeout: 10_000 })
      .toBe(true)

    // —— 收起：整列隐藏、终端变宽、顶栏开关 aria-expanded 同步 ——
    const collapse = page.getByRole('button', { name: '收起会话栏' })
    await expect(collapse).toHaveAttribute('aria-expanded', 'true')
    const widthBefore = (await workspaceBox(page).boundingBox())?.width ?? 0
    await collapse.click()
    await expect(bar).toBeHidden()
    const expand = page.getByRole('button', { name: '展开会话栏' })
    await expect(expand).toHaveAttribute('aria-expanded', 'false')
    await expect
      .poll(async () => (await workspaceBox(page).boundingBox())?.width ?? 0, { timeout: 10_000 })
      .toBeGreaterThan(widthBefore + 100)

    // —— 快捷键 Ctrl+Shift+B 展开（Ctrl+B 留给 tmux，不接管），分组折叠状态保持 ——
    await page.keyboard.press('Control+Shift+B')
    await expect(bar).toBeVisible()
    await expect(page.getByTestId('group-Local')).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByTestId('tab-本地终端')).toBeHidden()
    await expect(page.getByTestId('tab-本地终端 (2)')).toBeVisible()

    await page.getByRole('button', { name: '收起会话栏' }).click()
    await expect(bar).toBeHidden()
    await expect.poll(async () => (await savedSettings(userData)).sidebarCollapsed, { timeout: 10_000 }).toBe(true)
  } finally {
    await app.close()
  }

  // —— 重启：收起状态与分组折叠状态都恢复 ——
  app = await launch(userData)
  try {
    const page = await app.firstWindow()
    const bar = rail(page)
    const expand = page.getByRole('button', { name: '展开会话栏' })
    await expect(expand).toBeVisible({ timeout: 20_000 })
    await expect(bar).toBeHidden()

    await expand.click()
    await expect(bar).toBeVisible()
    await expect(page.getByTestId('group-Local')).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByTestId('tab-本地终端')).toBeHidden()

    await page.getByTestId('group-Local').click()
    await expect(page.getByTestId('tab-本地终端')).toBeVisible()
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('会话行右键菜单：移动分组、改名与关闭', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-rail-menu-'))
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(rail(page)).toBeVisible({ timeout: 20_000 })

    // 先在同一分组里再开一个：分组留空走自动 Local。
    const dialog = await openNewSession(page)
    await expect(dialog.getByLabel('分组')).toHaveValue('')
    await dialog.getByRole('button', { name: '本地终端' }).click()
    await expect(page.getByTestId('group-Local')).toContainText('2')

    const row = page.getByTestId('tab-本地终端')
    const menu = page.getByRole('menu')

    // —— Esc 关闭菜单 ——
    await row.click({ button: 'right' })
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('menuitem')).toHaveText(['重命名', '移动到分组…', '关闭'])
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()

    // —— 点击外部关闭菜单 ——
    await row.click({ button: 'right' })
    await expect(menu).toBeVisible()
    await page.locator('.terminal-pane').click()
    await expect(menu).toBeHidden()

    // —— 移动到分组：两侧计数同步 ——
    await row.click({ button: 'right' })
    await menu.getByRole('menuitem', { name: '移动到分组…' }).click()
    const moveDialog = page.getByRole('dialog', { name: '移动到分组' })
    const groupInput = moveDialog.getByLabel('分组')
    await expect(groupInput).toHaveValue('Local')
    await groupInput.fill('Backend')
    await groupInput.press('Enter')
    await expect(moveDialog).toBeHidden()
    await expect(page.getByTestId('group-Backend')).toContainText('1')
    await expect(page.getByTestId('group-Local')).toContainText('1')

    // 折叠 Backend 能收起这行，证明它确实落在 Backend 而不是 Local。
    await page.getByTestId('group-Backend').click()
    await expect(page.getByTestId('tab-本地终端')).toBeHidden()
    await page.getByTestId('group-Backend').click()
    await expect(page.getByTestId('tab-本地终端')).toBeVisible()

    // —— 双击改名只影响该会话 ——
    await page.getByTestId('tab-本地终端').dblclick()
    const rename = page.getByLabel('会话名称')
    await expect(rename).toHaveValue('本地终端')
    await rename.fill('生产机')
    await rename.press('Enter')
    await expect(page.getByTestId('tab-生产机')).toBeVisible()
    await expect(page.getByTestId('tab-本地终端 (2)')).toBeVisible()

    // —— 空名被拒绝 ——
    await page.getByTestId('tab-生产机').dblclick()
    await page.getByLabel('会话名称').fill('   ')
    await page.getByLabel('会话名称').press('Enter')
    await expect(page.getByTestId('tab-生产机')).toBeVisible()

    // —— Esc 取消改名 ——
    await page.getByTestId('tab-生产机').dblclick()
    await page.getByLabel('会话名称').fill('临时')
    await page.getByLabel('会话名称').press('Escape')
    await expect(page.getByTestId('tab-生产机')).toBeVisible()
    await expect(page.getByTestId('tab-临时')).toHaveCount(0)

    // —— 菜单关闭：Backend 空后从会话栏消失 ——
    await page.getByTestId('tab-生产机').click({ button: 'right' })
    await page.getByRole('menuitem', { name: '关闭' }).click()
    await expect(page.getByTestId('group-Backend')).toHaveCount(0)
    await expect(page.getByTestId('group-Local')).toContainText('1')
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('新建会话：分组输入预填最近分组、留空自动归组', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-rail-prefill-'))
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(rail(page)).toBeVisible({ timeout: 20_000 })

    // 首次启动没有最近分组：输入框为空，留空建会话按自动规则进 Local。
    let dialog = await openNewSession(page)
    await expect(dialog.getByLabel('分组')).toHaveValue('')
    await dialog.getByRole('button', { name: '本地终端' }).click()
    await expect(page.getByTestId('group-Local')).toContainText('2')

    // 在 Frontend 建会话后，再次打开预填 Frontend。
    await newLocalSession(page, 'Frontend')
    dialog = await openNewSession(page)
    await expect(dialog.getByLabel('分组')).toHaveValue('Frontend')
    await dialog.getByLabel('分组').fill('Backend')
    await dialog.getByRole('button', { name: '本地终端' }).click()
    await expect(page.getByTestId('group-Backend')).toContainText('1')
    expect(await groupTop(page, 'group-Frontend')).toBeLessThan(await groupTop(page, 'group-Backend'))

    // 最近分组随创建刷新：再打开预填 Backend。
    dialog = await openNewSession(page)
    await expect(dialog.getByLabel('分组')).toHaveValue('Backend')
    await dialog.getByRole('button', { name: '关闭' }).click()
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})
