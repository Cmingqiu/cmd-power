import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { startTestSshServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'

const PANEL = '[data-testid="files-pane"][aria-hidden="false"]'

async function launch(userData: string, home: string, env: Record<string, string> = {}): Promise<ElectronApplication> {
  return await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      USERPROFILE: home,
      HOME: home,
      ...env,
    },
  })
}

async function seedHome(home: string): Promise<string> {
  const project = join(home, 'project-alpha')
  await mkdir(join(project, 'src'), { recursive: true })
  await mkdir(join(project, 'empty'), { recursive: true })
  await writeFile(join(project, 'readme.md'), '# alpha\n'.repeat(80), 'utf8')
  await writeFile(join(project, 'src', 'main.ts'), 'export const value = 1\n', 'utf8')
  // 目录联接在 Windows 上不需要管理员权限，本地数据源会把它归为 other（链接图标）。
  await symlink(project, join(home, 'link-alpha'), 'junction')
  return project
}

async function switchTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  await page.getByRole('button', { name: '设置' }).click()
  const dialog = page.getByRole('dialog', { name: '设置' })
  await dialog.getByRole('tab', { name: '外观' }).click()
  await dialog.getByLabel('应用主题').selectOption(theme)
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  await dialog.getByRole('button', { name: '关闭' }).click()
  await expect(dialog).toHaveCount(0)
  await page.mouse.move(320, 200)
  await page.waitForTimeout(250)
}

type Style = {
  color: string
  backgroundColor: string
  borderTopColor: string
  borderTopWidth: string
  borderTopStyle: string
  outlineColor: string
  outlineWidth: string
  outlineStyle: string
  opacity: string
  focusVisible: boolean
}

async function styleOf(locator: ReturnType<Page['locator']>): Promise<Style> {
  return await locator.evaluate((element) => {
    const style = getComputedStyle(element)
    return {
      color: style.color,
      backgroundColor: style.backgroundColor,
      borderTopColor: style.borderTopColor,
      borderTopWidth: style.borderTopWidth,
      borderTopStyle: style.borderTopStyle,
      outlineColor: style.outlineColor,
      outlineWidth: style.outlineWidth,
      outlineStyle: style.outlineStyle,
      opacity: style.opacity,
      focusVisible: element.matches(':focus-visible'),
    }
  })
}

function channels(color: string): [number, number, number] {
  const match = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/.exec(color)
  if (!match) throw new Error(`无法解析颜色：${color}`)
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function luminance(color: string): number {
  const values = channels(color).map((channel) => {
    const normalized = channel / 255
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * (values[0] ?? 0) + 0.7152 * (values[1] ?? 0) + 0.0722 * (values[2] ?? 0)
}

function contrast(foreground: string, background: string): number {
  const first = luminance(foreground)
  const second = luminance(background)
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}

function composite(foreground: string, background: string): string {
  const match = /^rgba\(([\d.]+),\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)\)$/.exec(foreground)
  if (!match) return foreground
  const alpha = Number(match[4])
  const bottom = channels(background)
  const top = [Number(match[1]), Number(match[2]), Number(match[3])]
  const mixed = top.map((channel, index) => Math.round(channel * alpha + (bottom[index] ?? 0) * (1 - alpha)))
  return `rgb(${mixed[0]}, ${mixed[1]}, ${mixed[2]})`
}

async function sendToPort(page: Page, index: number, text: string): Promise<void> {
  await page.evaluate(
    ({ portIndex, value }) => {
      const ports = (window as unknown as { __termPorts?: MessagePort[] }).__termPorts
      const port = ports?.[portIndex]
      if (!port) throw new Error(`端口 ${portIndex} 尚未就绪`)
      port.postMessage({ t: 'input', data: new TextEncoder().encode(value).buffer })
    },
    { portIndex: index, value: text },
  )
}

async function focusByKeyboard(page: Page, locator: ReturnType<Page['locator']>): Promise<Style> {
  await locator.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(locator).toBeFocused()
  return await styleOf(locator)
}

test('浅色下文件区与终端工具条使用纸灰表面和清楚边界，切回深色恢复基线', async () => {
  test.setTimeout(240_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-theme-files-tools-data-'))
  const home = await mkdtemp(join(tmpdir(), 'cmdpower-theme-files-tools-home-'))
  let app: ElectronApplication | undefined
  try {
    const project = await seedHome(home)
    app = await launch(userData, home)
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    const panel = page.locator(PANEL)
    await expect(panel).toBeVisible({ timeout: 20_000 })
    const projectRow = panel.getByTestId(`tree-row-${project}`)
    await expect(projectRow).toBeVisible({ timeout: 20_000 })
    await projectRow.click()
    await expect(panel.getByTestId(`tree-row-${join(project, 'readme.md')}`)).toBeVisible()

    // 深色基线：选中行名称保持原来的亮字。
    await expect.poll(async () => (await styleOf(panel.locator('.file-row--selected .file-row__name'))).color).toBe(
      'rgb(234, 250, 244)',
    )

    await switchTheme(page, 'light')

    // 文件区使用纸灰表面，而不是继续透出窗口画布。
    await expect.poll(async () => (await styleOf(page.locator('.file-pane'))).backgroundColor).toBe('rgb(241, 245, 243)')
    expect((await styleOf(panel.locator('.files__title'))).color).toBe('rgb(28, 43, 41)')

    // 选中行名称改用浅色选中墨色，默认文件名与大小、根路径达到正文对比底线。
    const selectedName = await styleOf(panel.locator('.file-row--selected .file-row__name'))
    expect(selectedName.color).toBe('rgb(14, 101, 84)')
    const selectedRow = await styleOf(panel.locator('.file-row--selected'))
    expect(selectedRow.backgroundColor).toBe('rgba(20, 115, 95, 0.1)')

    const fileName = await styleOf(panel.locator('.file-row--file .file-row__name'))
    expect(fileName.color).toBe('rgb(53, 71, 68)')
    const size = await styleOf(panel.locator('.file-row__size'))
    expect(contrast(size.color, 'rgb(241, 245, 243)')).toBeGreaterThanOrEqual(4.5)
    const root = await styleOf(panel.locator('.files__root'))
    expect(contrast(root.color, 'rgb(241, 245, 243)')).toBeGreaterThanOrEqual(4.5)
    const follow = await styleOf(panel.locator('.files__follow'))
    expect(contrast(follow.color, 'rgb(241, 245, 243)')).toBeGreaterThanOrEqual(4.5)

    // 目录图标、展开符号与符号链接（other）标识在纸灰底上仍可辨。
    const dirIcon = await styleOf(panel.locator('.file-row--dir .file-row__icon').first())
    expect(dirIcon.color).toBe('rgb(15, 93, 77)')
    expect(contrast(dirIcon.color, 'rgb(241, 245, 243)')).toBeGreaterThanOrEqual(3)
    const caret = await styleOf(panel.locator('.file-row--dir .file-row__caret').first())
    expect(contrast(caret.color, 'rgb(241, 245, 243)')).toBeGreaterThanOrEqual(3)
    const linkedRow = panel.locator('.file-row--other')
    await expect(linkedRow).toContainText('link-alpha')
    await expect(linkedRow.locator('.file-row__icon svg')).toBeVisible()
    expect(contrast((await styleOf(linkedRow.locator('.file-row__name'))).color, 'rgb(241, 245, 243)')).toBeGreaterThanOrEqual(4.5)
    expect(contrast((await styleOf(linkedRow.locator('.file-row__icon'))).color, 'rgb(241, 245, 243)')).toBeGreaterThanOrEqual(3)

    // 操作图标悬停反馈在浅色下是低透明度墨色，不是白色叠层。
    const refresh = panel.getByTestId('files-refresh')
    await refresh.hover()
    await expect.poll(async () => (await styleOf(refresh)).backgroundColor).toBe('rgba(28, 43, 41, 0.08)')
    await page.mouse.move(320, 200)

    // 终端工具条按钮在浅色下不靠整体透明度压淡边界，边框和文字达到对比底线。
    const terminalTools = page.locator('.terminal-layer--active .terminal-tools')
    const searchButton = terminalTools.getByRole('button', { name: '打开缓冲区搜索' })
    const toolStyle = await styleOf(searchButton)
    expect(toolStyle.backgroundColor).toBe('rgb(252, 253, 252)')
    expect(toolStyle.borderTopColor).toBe('rgb(120, 140, 136)')
    expect(toolStyle.borderTopWidth).toBe('1px')
    expect(toolStyle.opacity).toBe('1')
    expect(contrast(toolStyle.color, 'rgb(247, 248, 250)')).toBeGreaterThanOrEqual(4.5)
    expect(contrast(toolStyle.borderTopColor, 'rgb(247, 248, 250)')).toBeGreaterThanOrEqual(3)

    await searchButton.hover()
    await expect.poll(async () => (await styleOf(searchButton)).borderTopColor).toBe('rgb(20, 115, 95)')
    const focused = await focusByKeyboard(page, searchButton)
    expect(focused).toMatchObject({
      focusVisible: true,
      outlineStyle: 'solid',
      outlineColor: 'rgb(20, 115, 95)',
    })
    expect(Number.parseFloat(focused.outlineWidth)).toBeGreaterThanOrEqual(1)

    // 终端搜索浮条、输入与按钮使用浅色浮起表面、实控件边框与深墨字。
    await searchButton.click()
    const search = terminalTools.locator('.terminal-search')
    await expect(search).toBeVisible()
    const searchWrap = await styleOf(search)
    expect(searchWrap.backgroundColor).toBe('rgb(252, 253, 252)')
    expect(searchWrap.borderTopColor).toBe('rgb(120, 140, 136)')

    const searchInput = search.getByLabel('搜索缓冲区')
    const inputStyle = await styleOf(searchInput)
    await expect(searchInput).toBeFocused()
    expect(inputStyle).toMatchObject({
      color: 'rgb(28, 43, 41)',
      backgroundColor: 'rgb(252, 253, 252)',
      borderTopColor: 'rgb(120, 140, 136)',
      borderTopWidth: '1px',
      borderTopStyle: 'solid',
      outlineStyle: 'solid',
      outlineColor: 'rgb(20, 115, 95)',
    })

    const searchButtonStyle = await styleOf(search.getByRole('button', { name: '下一个' }))
    expect(searchButtonStyle).toMatchObject({
      color: 'rgb(28, 43, 41)',
      backgroundColor: 'rgb(252, 253, 252)',
      borderTopColor: 'rgb(120, 140, 136)',
    })
    expect(contrast(searchButtonStyle.borderTopColor, searchButtonStyle.backgroundColor)).toBeGreaterThanOrEqual(3)

    await searchInput.fill('zzz-no-such-text')
    const empty = search.locator('.terminal-search__empty')
    await expect(empty).toBeVisible()
    const emptyStyle = await styleOf(empty)
    expect(emptyStyle.color).toBe('rgb(168, 66, 55)')
    expect(contrast(emptyStyle.color, searchWrap.backgroundColor)).toBeGreaterThanOrEqual(4.5)
    await search.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(search).toHaveCount(0)

    // 切回深色恢复原基线。
    await switchTheme(page, 'dark')
    await expect.poll(async () => (await styleOf(panel.locator('.file-row--selected .file-row__name'))).color).toBe(
      'rgb(234, 250, 244)',
    )
    expect((await styleOf(terminalTools.getByRole('button', { name: '打开缓冲区搜索' }))).opacity).toBe('0.75')
    expect((await styleOf(page.locator('.file-pane'))).backgroundColor).toBe('rgba(18, 23, 29, 0.6)')
    expect((await styleOf(panel.locator('.file-row__size'))).color).toBe('rgb(106, 119, 132)')
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('浅色下文件搜索、失败提示、折叠窄条与键盘焦点清楚可读', async () => {
  test.setTimeout(240_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-theme-files-states-data-'))
  const home = await mkdtemp(join(tmpdir(), 'cmdpower-theme-files-states-home-'))
  let app: ElectronApplication | undefined
  try {
    const project = await seedHome(home)
    app = await launch(userData, home)
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    const panel = page.locator(PANEL)
    await expect(panel).toBeVisible({ timeout: 20_000 })
    const projectRow = panel.getByTestId(`tree-row-${project}`)
    await expect(projectRow).toBeVisible({ timeout: 20_000 })
    await projectRow.click()
    await expect(panel.getByTestId(`tree-row-${join(project, 'readme.md')}`)).toBeVisible()
    await switchTheme(page, 'light')

    // 文件搜索输入：浅色输入面、实控件边框、墨色文本与可见焦点。
    await panel.getByTestId('files-search').click()
    const searchInput = panel.getByTestId('files-search-input')
    await expect(searchInput).toBeVisible()
    await expect(searchInput).toBeFocused()
    const searchInputStyle = await styleOf(searchInput)
    expect(searchInputStyle).toMatchObject({
      color: 'rgb(28, 43, 41)',
      backgroundColor: 'rgb(252, 253, 252)',
      borderTopColor: 'rgb(120, 140, 136)',
      borderTopWidth: '1px',
      borderTopStyle: 'solid',
      outlineStyle: 'solid',
      outlineColor: 'rgb(20, 115, 95)',
    })

    await searchInput.fill('readme')
    await searchInput.press('Enter')
    const readmeHit = panel.getByTestId(`search-row-${join(project, 'readme.md')}`)
    await expect(readmeHit).toBeVisible({ timeout: 20_000 })
    await expect(panel.getByTestId('files-search-status')).toHaveAttribute('data-state', 'done')
    const status = await styleOf(panel.getByTestId('files-search-status'))
    expect(contrast(status.color, 'rgb(241, 245, 243)')).toBeGreaterThanOrEqual(4.5)
    expect(contrast((await styleOf(readmeHit.locator('.file-row__name'))).color, 'rgb(241, 245, 243)')).toBeGreaterThanOrEqual(4.5)
    await readmeHit.click()
    await expect(panel.getByTestId('files-search-bar')).toHaveCount(0)
    const selectedReadme = panel.getByTestId(`tree-row-${join(project, 'readme.md')}`)
    await expect(selectedReadme).toBeVisible({ timeout: 10_000 })
    await expect(selectedReadme).toHaveClass(/file-row--selected/)
    expect((await styleOf(selectedReadme.locator('.file-row__name'))).color).toBe('rgb(14, 101, 84)')
    expect((await styleOf(selectedReadme)).backgroundColor).toBe('rgba(20, 115, 95, 0.1)')

    // 目录结果里的「目录」备注使用可读的次级墨色。
    await panel.getByTestId('files-search').click()
    await panel.getByTestId('files-search-input').fill('project')
    await panel.getByTestId('files-search-input').press('Enter')
    const projectHit = panel.getByTestId(`search-row-${project}`)
    await expect(projectHit).toBeVisible({ timeout: 20_000 })
    await expect(projectHit.locator('.file-row__note')).toHaveText('目录')
    const note = await styleOf(projectHit.locator('.file-row__note'))
    expect(contrast(note.color, 'rgb(241, 245, 243)')).toBeGreaterThanOrEqual(4.5)
    await panel.getByTestId('files-search-close').click()
    await expect(panel.getByTestId('files-search-bar')).toHaveCount(0)

    // 真实操作失败条：在 readme.md 所在目录再次新建同名文件。
    await panel.getByTestId('files-new-file').click()
    const prompt = page.getByRole('dialog', { name: '新建文件' })
    await prompt.getByLabel('文件名').fill('readme.md')
    await prompt.getByRole('button', { name: '创建' }).click()
    const errorBar = panel.locator('.files__error')
    await expect(errorBar).toBeVisible({ timeout: 10_000 })
    const errorStyle = await styleOf(errorBar)
    expect(errorStyle.color).toBe('rgb(168, 66, 55)')
    expect(contrast(errorStyle.color, 'rgb(241, 245, 243)')).toBeGreaterThanOrEqual(4.5)

    // 树行悬停用低透明度墨色，键盘焦点用浅色强调环。
    const readmeRow = panel.getByTestId(`tree-row-${join(project, 'readme.md')}`)
    await readmeRow.hover()
    await expect.poll(async () => (await styleOf(readmeRow)).backgroundColor).toBe('rgba(28, 43, 41, 0.04)')
    const focusedRow = await focusByKeyboard(page, readmeRow)
    expect(focusedRow).toMatchObject({
      focusVisible: true,
      outlineStyle: 'solid',
      outlineColor: 'rgb(20, 115, 95)',
    })
    const focusedOp = await focusByKeyboard(page, panel.getByTestId('files-new-file'))
    expect(focusedOp).toMatchObject({
      focusVisible: true,
      outlineStyle: 'solid',
      outlineColor: 'rgb(20, 115, 95)',
    })
    await page.mouse.move(320, 200)

    // 折叠窄条跟随纸灰表面，标签可读，展开按钮悬停反馈不是白色叠层。
    await panel.getByTestId('files-status-collapse').click()
    const strip = page.getByTestId('files-strip')
    await expect(strip).toBeVisible()
    expect((await styleOf(strip)).backgroundColor).toBe('rgb(241, 245, 243)')
    const stripLabel = await styleOf(strip.locator('.files-strip__label'))
    expect(stripLabel.color).toBe('rgb(91, 110, 106)')
    expect(contrast(stripLabel.color, 'rgb(241, 245, 243)')).toBeGreaterThanOrEqual(4.5)
    const expand = strip.getByTestId('files-expand')
    expect((await styleOf(expand)).color).toBe('rgb(91, 110, 106)')
    await expand.hover()
    await expect.poll(async () => (await styleOf(expand)).backgroundColor).toBe('rgba(28, 43, 41, 0.06)')
    await expand.click()
    await expect(panel).toBeVisible()
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('浅色下空目录提示与可见滚动条不再透出深色', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-theme-files-empty-data-'))
  const home = await mkdtemp(join(tmpdir(), 'cmdpower-theme-files-empty-home-'))
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData, home)
    const page = await app.firstWindow()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    const panel = page.locator(PANEL)
    await expect(panel).toBeVisible({ timeout: 20_000 })
    const empty = panel.locator('.files__empty')
    await expect(empty).toHaveText('目录为空', { timeout: 20_000 })
    await switchTheme(page, 'light')
    expect((await styleOf(page.locator('.file-pane'))).backgroundColor).toBe('rgb(241, 245, 243)')
    const emptyStyle = await styleOf(empty)
    expect(emptyStyle.color).toBe('rgb(91, 110, 106)')
    expect(contrast(emptyStyle.color, 'rgb(241, 245, 243)')).toBeGreaterThanOrEqual(4.5)

    // 真实溢出后，自定义滚动条轨道透明、滑块使用浅色墨色而不是白色叠层。
    for (let index = 0; index < 40; index += 1) {
      await writeFile(join(home, `file-${String(index).padStart(2, '0')}-long-name.txt`), 'x'.repeat(200), 'utf8')
    }
    await panel.getByTestId('files-refresh').click()
    await expect(panel.getByTestId(`tree-row-${join(home, 'file-00-long-name.txt')}`)).toBeVisible({ timeout: 20_000 })
    const scrollbar = await panel.locator('.file-tree').evaluate((element) => ({
      overflow: element.scrollHeight > element.clientHeight,
      width: getComputedStyle(element, '::-webkit-scrollbar').width,
      thumb: getComputedStyle(element, '::-webkit-scrollbar-thumb').backgroundColor,
      track: getComputedStyle(element, '::-webkit-scrollbar-track').backgroundColor,
    }))
    expect(scrollbar).toEqual({
      overflow: true,
      width: '10px',
      thumb: 'rgba(28, 43, 41, 0.22)',
      track: 'rgba(0, 0, 0, 0)',
    })
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('浅色下远端文件面板的当前目录与传输状态条跟随纸灰表面', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-theme-files-remote-'))
  const downloadDir = join(userData, 'downloads')
  await mkdir(downloadDir, { recursive: true })
  const server = await startTestSshServer({
    sftp: new VirtualFs({
      '/data': 'dir',
      '/data/big.txt': 'download-me\n',
    }),
  })
  let app: ElectronApplication | undefined
  try {
    await mkdir(join(userData, '.ssh'), { recursive: true })
    await writeFile(
      join(userData, '.ssh', 'config'),
      ['Host imported-box', '  HostName 127.0.0.1', `  Port ${server.port}`, '  User tester', ''].join('\n'),
      'utf8',
    )
    app = await launch(userData, userData, {
      CMDPOWER_TEST_DOWNLOAD_DIR: downloadDir,
      CMDPOWER_TEST_TRANSFER_DELAY_MS: '5000',
    })
    const page = await app.firstWindow()
    await page.getByRole('button', { name: '主机' }).click()
    await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: /imported-box/ }).click()
    const passwordDialog = page.getByRole('dialog', { name: '输入密码' })
    await expect(passwordDialog).toBeVisible({ timeout: 10_000 })
    await passwordDialog.getByLabel('密码').fill('test-password')
    await passwordDialog.getByRole('button', { name: '连接' }).click()
    const hostKeyDialog = page.getByRole('dialog', { name: '确认服务器指纹' })
    await expect(hostKeyDialog).toBeVisible({ timeout: 15_000 })
    await hostKeyDialog.getByRole('button', { name: '信任并继续' }).click()
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    const panel = page.locator(PANEL)
    await expect(panel).toBeVisible({ timeout: 20_000 })
    await switchTheme(page, 'light')

    // 远端 shell 上报 cwd 后，定位行名称与左侧指示线在浅色下清楚可读。
    await sendToPort(page, 1, 'pwd-report:/data')
    await expect(panel.getByText('跟随 /data')).toBeVisible({ timeout: 10_000 })
    const cwdRow = panel.locator('.file-row--cwd')
    await expect(cwdRow).toContainText('data')
    const cwdName = await styleOf(cwdRow.locator('.file-row__name'))
    expect(cwdName.color).toBe('rgb(14, 101, 84)')
    expect(contrast(cwdName.color, 'rgb(241, 245, 243)')).toBeGreaterThanOrEqual(4.5)
    expect(await cwdRow.evaluate((element) => getComputedStyle(element).boxShadow)).toContain('rgb(15, 93, 77)')

    // 真实下载进行中出现操作状态条：纸灰底上使用淡强调洗色与可读墨色。
    await panel.getByTestId('tree-row-/data/big.txt').click()
    await panel.getByTestId('files-status-download').click()
    // 状态条在传输结束后约 600ms 消失，出现时立即在同一帧内取计算样式，避免轮询错过。
    const transferHandle = await page.waitForFunction(
      () => {
        const element = document.querySelector('[data-testid="files-pane"][aria-hidden="false"] .files__transfer')
        if (!element || !element.textContent?.includes('下载 big.txt')) return null
        const cancel = element.querySelector('button')
        if (!cancel) return null
        const style = getComputedStyle(element)
        const cancelStyle = getComputedStyle(cancel)
        return {
          backgroundColor: style.backgroundColor,
          color: style.color,
          cancelBorder: cancelStyle.borderTopColor,
          cancelColor: cancelStyle.color,
        }
      },
      undefined,
      { timeout: 15_000 },
    )
    const transferStyle = (await transferHandle.jsonValue()) as {
      backgroundColor: string
      color: string
      cancelBorder: string
      cancelColor: string
    }
    expect(transferStyle.backgroundColor).toBe('rgba(20, 115, 95, 0.1)')
    const transferSurface = composite(transferStyle.backgroundColor, 'rgb(241, 245, 243)')
    expect(contrast(transferStyle.color, transferSurface)).toBeGreaterThanOrEqual(4.5)
    expect(transferStyle.cancelBorder).toBe('rgb(120, 140, 136)')
    expect(contrast(transferStyle.cancelColor, transferSurface)).toBeGreaterThanOrEqual(4.5)
  } finally {
    await app?.close()
    await server.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})
