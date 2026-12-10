import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'

/** 会话栏只依赖本地终端：这里不起 SSH fixture，验证布局、收起与持久化即可。 */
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

function sidebar(page: Page) {
  return page.locator('#sessions-sidebar')
}

function workspaceBox(page: Page) {
  return page.locator('main.workspace')
}

async function savedSidebarCollapsed(userData: string): Promise<boolean | undefined> {
  try {
    const raw = JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8')) as {
      sidebarCollapsed?: boolean
    }
    return raw.sidebarCollapsed
  } catch {
    return undefined
  }
}

test('会话栏：渐变新建按钮在左上、可收起展开、收起状态跨重启保留', async () => {
  test.setTimeout(120_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-session-sidebar-'))

  let app = await launch(userData)
  try {
    const page = await app.firstWindow()
    const bar = sidebar(page)
    await expect(bar).toBeVisible({ timeout: 20_000 })
    await expect(page.getByRole('tablist', { name: '会话' }).getByRole('tab')).toHaveCount(1)

    // —— 布局：会话栏在左，终端在右；新建按钮在会话栏顶部且是渐变 ——
    const barBox = await bar.boundingBox()
    const workspace = await workspaceBox(page).boundingBox()
    if (!barBox || !workspace) throw new Error('布局盒子缺失')
    expect(barBox.x).toBeLessThan(workspace.x)

    const newButton = page.getByRole('button', { name: '新建会话' })
    const newBox = await newButton.boundingBox()
    if (!newBox) throw new Error('新建按钮没有 boundingBox')
    expect(newBox.y).toBeLessThan(barBox.y + 40)
    const backgroundImage = await newButton.evaluate((element) => getComputedStyle(element).backgroundImage)
    expect(backgroundImage).toContain('linear-gradient')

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

    // —— 快捷键 Ctrl+Shift+B 展开（Ctrl+B 留给 tmux，不接管） ——
    await page.keyboard.press('Control+Shift+B')
    await expect(bar).toBeVisible()

    // —— 再收起并等落盘：重启用同一个数据目录验证持久化 ——
    await page.getByRole('button', { name: '收起会话栏' }).click()
    await expect(bar).toBeHidden()
    await expect.poll(() => savedSidebarCollapsed(userData), { timeout: 10_000 }).toBe(true)
  } finally {
    await app.close()
  }

  app = await launch(userData)
  try {
    const page = await app.firstWindow()
    const expand = page.getByRole('button', { name: '展开会话栏' })
    await expect(expand).toBeVisible({ timeout: 20_000 })
    await expect(sidebar(page)).toBeHidden()

    // 展开后可继续操作：会话行仍在，终端焦点不会被会话栏抢走。
    await expand.click()
    await expect(sidebar(page)).toBeVisible()
    await expect(page.getByRole('tablist', { name: '会话' }).getByRole('tab')).toHaveCount(1)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})
