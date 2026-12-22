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

function railColumn(page: Page) {
  return page.locator('.rail-column')
}

async function railWidth(page: Page): Promise<number> {
  const box = await railColumn(page).boundingBox()
  return box?.width ?? 0
}

/** 从会话栏分隔条中点水平拖动 deltaX 像素（正值向右 = 栏变宽）；分步让出一帧，重排才跟得上。 */
async function dragRail(page: Page, deltaX: number): Promise<void> {
  const handle = page.getByRole('separator', { name: '调整会话栏宽度' })
  const box = await handle.boundingBox()
  if (!box) throw new Error('会话栏分隔条没有 boundingBox')
  const x = Math.round(box.x + 2)
  const y = Math.round(box.y + box.height / 2)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.waitForTimeout(40)
  const steps = 8
  for (let step = 1; step <= steps; step += 1) {
    await page.mouse.move(x + (deltaX * step) / steps, y)
    await page.waitForTimeout(30)
  }
  await page.waitForTimeout(40)
  await page.mouse.up()
}

async function savedSettings(userData: string): Promise<{
  sidebarCollapsed?: boolean
  collapsedGroups?: Record<string, boolean>
  railWidth?: number
}> {
  try {
    return JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8')) as {
      sidebarCollapsed?: boolean
      collapsedGroups?: Record<string, boolean>
      railWidth?: number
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

    // —— 栏头对齐：品牌靠左，新建按钮贴右缘（设计稿 `.brand{margin-right:auto}`） ——
    const brandBox = await page.getByTestId('brand-lockup').boundingBox()
    if (!brandBox) throw new Error('品牌锁版没有 boundingBox')
    expect(brandBox.x).toBeLessThan(20)
    const railRight = barBox.x + barBox.width
    expect(railRight - (newBox.x + newBox.width)).toBeLessThanOrEqual(14)

    // —— 栏底工具行：恰好「折叠会话栏 / 设置 / 主机」三个低对比图标入口 ——
    const foot = page.locator('.rail__foot')
    await expect(foot.getByRole('button')).toHaveCount(3)
    const collapseEntry = page.getByTestId('rail-collapse')
    const settingsEntry = page.getByTestId('rail-settings')
    const hostsEntry = page.getByTestId('rail-hosts')
    await expect(collapseEntry).toHaveAttribute('title', /收起会话栏/)
    await expect(settingsEntry).toHaveAttribute('title', '设置')
    await expect(hostsEntry).toHaveAttribute('title', '主机')
    for (const entry of [collapseEntry, settingsEntry, hostsEntry]) {
      // 图标按钮：没有文字，图标取 --ink-4 的低对比色而不是正文色。
      await expect(entry.locator('svg')).toHaveCount(1)
      await expect(entry).toHaveText('')
      expect(await entry.evaluate((element) => getComputedStyle(element).color)).toBe('rgb(106, 119, 132)')
    }

    // —— 悬停反馈：图标提亮 + 出现淡底色 ——
    await settingsEntry.hover()
    await expect
      .poll(() => settingsEntry.evaluate((element) => getComputedStyle(element).color))
      .toBe('rgb(185, 197, 209)')
    await expect
      .poll(() => settingsEntry.evaluate((element) => getComputedStyle(element).backgroundColor))
      .toBe('rgba(255, 255, 255, 0.05)')
    await page.mouse.move(workspace.x + workspace.width / 2, workspace.y + workspace.height / 2)

    // —— 聚焦反馈：键盘 Tab 到设置入口时出现强调色描边 ——
    await page.getByTestId('rail-new').focus()
    let focusReached = false
    for (let step = 0; step < 16 && !focusReached; step += 1) {
      await page.keyboard.press('Tab')
      focusReached = await page.evaluate(
        () => document.activeElement?.getAttribute('data-testid') === 'rail-settings',
      )
    }
    expect(focusReached).toBe(true)
    expect(
      await settingsEntry.evaluate((element) => {
        const style = getComputedStyle(element)
        return {
          focusVisible: element.matches(':focus-visible'),
          outlineStyle: style.outlineStyle,
          outlineColor: style.outlineColor,
        }
      }),
    ).toEqual({ focusVisible: true, outlineStyle: 'solid', outlineColor: 'rgb(63, 191, 154)' })

    // —— 两个入口都打开既有弹窗 ——
    await settingsEntry.click()
    const settingsDialog = page.getByRole('dialog', { name: '设置' })
    await expect(settingsDialog).toBeVisible()
    await settingsDialog.getByRole('button', { name: '关闭' }).click()
    await expect(settingsDialog).toBeHidden()

    await hostsEntry.click()
    const hostsDialog = page.getByRole('dialog', { name: '主机管理' })
    await expect(hostsDialog).toBeVisible()
    await hostsDialog.getByRole('button', { name: '关闭' }).click()
    await expect(hostsDialog).toBeHidden()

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

    // —— 收起：56px 窄条、只留工具图标、栏底工具行贴底，终端变宽 ——
    const collapse = page.getByRole('button', { name: '收起会话栏' })
    await expect(collapse).toHaveAttribute('aria-expanded', 'true')
    const widthBefore = (await workspaceBox(page).boundingBox())?.width ?? 0
    await collapse.click()
    await expect(bar).toBeHidden()
    await expect.poll(() => railWidth(page), { timeout: 10_000 }).toBeCloseTo(56, 0)
    // 窄条里不出现分组名、会话标题与新建按钮。
    await expect(page.getByTestId('rail-new')).toBeHidden()
    await expect(page.getByTestId('group-Local')).toBeHidden()
    await expect(page.getByTestId('tab-本地终端 (2)')).toBeHidden()
    // 三个工具图标仍在，且工具行贴着状态栏上沿（没有掉到栏顶）。
    for (const entry of [collapseEntry, settingsEntry, hostsEntry]) await expect(entry).toBeVisible()
    const footBox = await page.locator('.rail__foot').boundingBox()
    const statusBox = await page.getByTestId('statusbar').boundingBox()
    if (!footBox || !statusBox) throw new Error('工具行或状态栏没有 boundingBox')
    expect(Math.abs(footBox.y + footBox.height - statusBox.y)).toBeLessThanOrEqual(1)
    const expand = page.getByRole('button', { name: '展开会话栏' })
    await expect(expand).toHaveAttribute('aria-expanded', 'false')
    await expect
      .poll(async () => (await workspaceBox(page).boundingBox())?.width ?? 0, { timeout: 10_000 })
      .toBeGreaterThan(widthBefore + 100)

    // —— 快捷键 Ctrl+Shift+B 展开（Ctrl+B 留给 tmux，不接管），宽度与分组折叠状态保持 ——
    await page.keyboard.press('Control+Shift+B')
    await expect(bar).toBeVisible()
    await expect.poll(() => railWidth(page), { timeout: 10_000 }).toBeCloseTo(252, 0)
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
    await expect.poll(() => railWidth(page), { timeout: 10_000 }).toBeCloseTo(252, 0)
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

test('移动分组弹框：覆盖整窗、不被遮挡，取消与点击移动均可完成', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-rail-modal-'))
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(rail(page)).toBeVisible({ timeout: 20_000 })

    // 再开一个本地终端，移动后两个分组都保留，便于核对计数。
    const createDialog = await openNewSession(page)
    await createDialog.getByRole('button', { name: '本地终端' }).click()
    await expect(page.getByTestId('group-Local')).toContainText('2')

    const row = page.getByTestId('tab-本地终端')
    const openMoveDialog = async () => {
      await row.click({ button: 'right' })
      await page.getByRole('menuitem', { name: '移动到分组…' }).click()
      const dialog = page.getByRole('dialog', { name: '移动到分组' })
      await expect(dialog).toBeVisible()
      return dialog
    }

    let moveDialog = await openMoveDialog()

    // 遮罩铺满视口；旧实现会被 .rail-column 的 backdrop-filter 限制在会话栏内。
    const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
    const backdropBox = await page.locator('.dialog-backdrop').boundingBox()
    if (!backdropBox) throw new Error('弹框遮罩没有 boundingBox')
    expect(backdropBox.x).toBeCloseTo(0, 0)
    expect(backdropBox.y).toBeCloseTo(0, 0)
    expect(backdropBox.width).toBeCloseTo(viewport.width, 0)
    expect(backdropBox.height).toBeCloseTo(viewport.height, 0)

    // 弹框主体、输入框与按钮都不越出视口，操作区没有被工作区裁掉。
    const parts = [
      moveDialog.locator('.dialog'),
      moveDialog.getByLabel('分组'),
      moveDialog.getByRole('button', { name: '取消', exact: true }),
      moveDialog.getByRole('button', { name: '移动', exact: true }),
    ]
    for (const part of parts) {
      const box = await part.boundingBox()
      if (!box) throw new Error('弹框部件没有 boundingBox')
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height)
    }

    // 取消：关闭弹框，会话仍在原分组。
    await moveDialog.getByRole('button', { name: '取消', exact: true }).click()
    await expect(moveDialog).toBeHidden()
    await expect(page.getByTestId('group-Local')).toContainText('2')

    // 移动：点击按钮（不是 Enter）完成；被遮挡时 Playwright 的命中检测会让点击失败。
    moveDialog = await openMoveDialog()
    await moveDialog.getByLabel('分组').fill('Backend')
    await moveDialog.getByRole('button', { name: '移动', exact: true }).click()
    await expect(moveDialog).toBeHidden()
    await expect(page.getByTestId('group-Backend')).toContainText('1')
    await expect(page.getByTestId('group-Local')).toContainText('1')
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('新建会话：分组输入默认留空、不沿用最近分组，显式分组仍生效', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-rail-prefill-'))
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(rail(page)).toBeVisible({ timeout: 20_000 })

    // 首次启动：输入框为空，留空建本地终端归入 Local。
    let dialog = await openNewSession(page)
    await expect(dialog.getByLabel('分组')).toHaveValue('')
    await dialog.getByRole('button', { name: '本地终端' }).click()
    await expect(page.getByTestId('group-Local')).toContainText('2')

    // 显式在 Frontend 建会话后，再次打开输入框仍为空；留空仍归 Local，不沿用 Frontend。
    await newLocalSession(page, 'Frontend')
    dialog = await openNewSession(page)
    await expect(dialog.getByLabel('分组')).toHaveValue('')
    await dialog.getByRole('button', { name: '本地终端' }).click()
    await expect(page.getByTestId('group-Local')).toContainText('3')
    await expect(page.getByTestId('group-Frontend')).toContainText('1')

    // 显式填写分组仍然生效，且不影响下一次新建的默认值。
    dialog = await openNewSession(page)
    await expect(dialog.getByLabel('分组')).toHaveValue('')
    await dialog.getByLabel('分组').fill('Backend')
    await dialog.getByRole('button', { name: '本地终端' }).click()
    await expect(page.getByTestId('group-Backend')).toContainText('1')
    expect(await groupTop(page, 'group-Frontend')).toBeLessThan(await groupTop(page, 'group-Backend'))
    dialog = await openNewSession(page)
    await expect(dialog.getByLabel('分组')).toHaveValue('')
    await dialog.getByRole('button', { name: '关闭' }).click()
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('会话栏宽度：拖动夹在 220–320、落盘、重启恢复，折叠展开保持拖动结果', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-rail-width-'))

  let app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(rail(page)).toBeVisible({ timeout: 20_000 })
    const handle = page.getByRole('separator', { name: '调整会话栏宽度' })
    await expect(handle).toBeVisible()
    await expect(handle).toHaveAttribute('aria-orientation', 'vertical')
    await expect(handle).toHaveAttribute('aria-valuemin', '220')
    await expect(handle).toHaveAttribute('aria-valuemax', '320')
    await expect(handle).toHaveAttribute('aria-valuenow', '252')
    expect(await railWidth(page)).toBeCloseTo(252, 0)

    // —— 往右拖过上限：夹到 320 并写盘 ——
    await dragRail(page, 200)
    await expect.poll(() => railWidth(page), { timeout: 10_000 }).toBeCloseTo(320, 0)
    await expect(handle).toHaveAttribute('aria-valuenow', '320')
    await expect.poll(async () => (await savedSettings(userData)).railWidth, { timeout: 10_000 }).toBe(320)

    // —— 往左拖过下限：夹到 220 ——
    await dragRail(page, -200)
    await expect.poll(() => railWidth(page), { timeout: 10_000 }).toBeCloseTo(220, 0)
    await expect(handle).toHaveAttribute('aria-valuenow', '220')
    await expect.poll(async () => (await savedSettings(userData)).railWidth, { timeout: 10_000 }).toBe(220)

    // —— 拖到区间中段 300：落盘后再折叠 → 展开，恢复的是拖动后的宽度 ——
    await dragRail(page, 80)
    await expect.poll(() => railWidth(page), { timeout: 10_000 }).toBeCloseTo(300, 0)
    await expect.poll(async () => (await savedSettings(userData)).railWidth, { timeout: 10_000 }).toBe(300)

    await page.getByTestId('rail-collapse').click()
    await expect(rail(page)).toBeHidden()
    await expect.poll(() => railWidth(page), { timeout: 10_000 }).toBeCloseTo(56, 0)
    await expect(page.getByRole('separator', { name: '调整会话栏宽度' })).toHaveCount(0)
    await page.getByTestId('rail-collapse').click()
    await expect(rail(page)).toBeVisible()
    await expect.poll(() => railWidth(page), { timeout: 10_000 }).toBeCloseTo(300, 0)
  } finally {
    await app.close()
  }

  // —— 重启：恢复拖动后的宽度 ——
  app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(rail(page)).toBeVisible({ timeout: 20_000 })
    const handle = page.getByRole('separator', { name: '调整会话栏宽度' })
    await expect.poll(() => railWidth(page), { timeout: 10_000 }).toBeCloseTo(300, 0)
    await expect(handle).toHaveAttribute('aria-valuenow', '300')

    // —— 键盘：方向键每次 ±16 ——
    await handle.focus()
    await expect(handle).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => railWidth(page), { timeout: 10_000 }).toBeCloseTo(316, 0)
    await page.keyboard.press('ArrowLeft')
    await expect.poll(() => railWidth(page), { timeout: 10_000 }).toBeCloseTo(300, 0)

    // —— 双击复位默认 252 并写盘 ——
    await handle.dblclick()
    await expect.poll(() => railWidth(page), { timeout: 10_000 }).toBeCloseTo(252, 0)
    await expect.poll(async () => (await savedSettings(userData)).railWidth, { timeout: 10_000 }).toBe(252)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('会话栏整栏收起时在顶部显示无字品牌标，展开后仍是完整品牌锁版', async () => {
  test.setTimeout(120_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-rail-brand-'))
  let app = await launch(userData)
  try {
    const page = await app.firstWindow()
    const lockup = page.getByTestId('brand-lockup')
    await expect(lockup).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('.rail-column')).toContainText('cmdpower')

    // 只折叠分组时整栏仍展开，品牌锁版不切换。
    const localGroup = page.getByTestId('group-Local')
    await localGroup.click()
    await expect(localGroup).toHaveAttribute('aria-expanded', 'false')
    await expect(lockup).toBeVisible()
    await expect(page.getByRole('img', { name: 'cmdpower' })).toHaveCount(1)
    await localGroup.click()
    await expect(localGroup).toHaveAttribute('aria-expanded', 'true')

    await page.getByRole('button', { name: '收起会话栏' }).click()
    await expect(rail(page)).toBeHidden()
    await expect(lockup).toBeHidden()
    await expect.poll(() => railWidth(page), { timeout: 10_000 }).toBeCloseTo(56, 0)

    const mark = page.getByRole('img', { name: 'cmdpower' })
    await expect(mark).toBeVisible()
    await expect(mark.locator('text')).toHaveCount(0)
    await expect
      .poll(() => page.locator('.rail-column').evaluate((element) => (element as HTMLElement).innerText))
      .not.toContain('cmdpower')

    const railBox = await railColumn(page).boundingBox()
    const markBox = await mark.boundingBox()
    if (!railBox || !markBox) throw new Error('窄栏或品牌标没有 boundingBox')
    expect(markBox.y).toBeGreaterThanOrEqual(railBox.y)
    expect(markBox.y + markBox.height).toBeLessThan(railBox.y + 52)
    expect(Math.abs(markBox.x + markBox.width / 2 - (railBox.x + railBox.width / 2))).toBeLessThanOrEqual(1)

    // 新实例隔离 SVG id，不抢占终端水印依赖的现有渐变定义。
    const markFill = await mark.locator(':scope > rect').first().getAttribute('fill')
    expect(markFill).toBe('url(#rail-brand-mark-glass)')
    await expect(page.locator('#rail-brand-mark-glass')).toHaveCount(1)
    await expect(page.locator('#brand-mark-glass').first()).toBeAttached()

    await page.getByRole('button', { name: '展开会话栏' }).click()
    await expect(rail(page)).toBeVisible()
    await expect(lockup).toBeVisible()
    await expect(page.locator('.rail__collapsed-head')).toHaveCount(0)
    await expect(page.locator('.rail-column')).toContainText('cmdpower')

    // 快捷键重新收起后无字品牌标仍在，且收起状态落盘用于重启验证。
    await page.keyboard.press('Control+Shift+B')
    await expect(rail(page)).toBeHidden()
    await expect(mark).toBeVisible()
    await expect.poll(async () => (await savedSettings(userData)).sidebarCollapsed, { timeout: 10_000 }).toBe(true)
  } finally {
    await app.close()
  }

  app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(rail(page)).toBeHidden({ timeout: 20_000 })
    await expect(page.getByTestId('brand-lockup')).toBeHidden()
    const mark = page.getByRole('img', { name: 'cmdpower' })
    await expect(mark).toBeVisible()
    await expect(mark.locator('text')).toHaveCount(0)
    await page.getByRole('button', { name: '展开会话栏' }).click()
    await expect(page.getByTestId('brand-lockup')).toBeVisible()
    await expect(page.locator('.rail__collapsed-head')).toHaveCount(0)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})
