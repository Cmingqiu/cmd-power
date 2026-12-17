import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { startTestSshServer, type TestServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'

let server: TestServer
let userData: string

function activeRows(page: Page) {
  return page.locator('.terminal-layer--active .xterm-rows')
}

function ghost(page: Page) {
  return page.locator('.terminal-layer--active .hint-ghost')
}

type TermTheme = { selectionBackground?: string; selectionForeground?: string }

/** 读活动终端当前生效的主题，用于断言搜索期换色。 */
function terminalTheme(page: Page): Promise<TermTheme> {
  return page.evaluate(() => {
    const term = (window as unknown as { __term?: { options: { theme: TermTheme } } }).__term
    return {
      selectionBackground: term?.options.theme.selectionBackground,
      selectionForeground: term?.options.theme.selectionForeground,
    }
  })
}

function hasSelection(page: Page): Promise<boolean | undefined> {
  return page.evaluate(() => (window as unknown as { __term?: { hasSelection: () => boolean } }).__term?.hasSelection())
}

async function focusTerminal(page: Page): Promise<void> {
  await page.locator('.terminal-layer--active .xterm-helper-textarea').focus()
}

async function type(page: Page, text: string): Promise<void> {
  await focusTerminal(page)
  await page.keyboard.type(text)
}

async function enter(page: Page): Promise<void> {
  await focusTerminal(page)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(200)
}

async function connect(page: Page): Promise<void> {
  await page.getByRole('button', { name: '主机' }).click()
  await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: /imported-box/ }).click()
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

async function openSettings(page: Page) {
  await page.getByRole('button', { name: '设置' }).click()
  const dialog = page.getByRole('dialog', { name: '设置' })
  await expect(dialog).toBeVisible()
  return dialog
}

test.beforeAll(async () => {
  userData = await mkdtemp(join(tmpdir(), 'cmdpower-settings-e2e-'))
  server = await startTestSshServer({ sftp: new VirtualFs({ '/etc': 'dir' }) })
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

test('设置持久化、热生效、提示开关、搜索与登录脚本', async () => {
  test.setTimeout(240_000)
  let app = await launch()
  try {
    const page = await app.firstWindow()
    await connect(page)

    // 建立一条历史，供后面的提示开关验证使用。
    await type(page, 'echo one')
    await enter(page)
    await expect(activeRows(page)).toContainText('echo one')

    // —— 提示总开关热生效 ——
    await type(page, 'echo on')
    await expect(ghost(page)).toBeVisible({ timeout: 10_000 })
    await page.keyboard.press('Escape')
    await enter(page)

    let settings = await openSettings(page)
    // 受控 checkbox 的勾选状态要等 IPC 写完设置后才会回流，所以不用 uncheck/check 的同步断言。
    await settings.getByLabel('启用输入提示').click()
    await expect(settings.getByLabel('启用输入提示')).not.toBeChecked()
    await settings.getByRole('button', { name: '关闭' }).click()

    await type(page, 'echo on')
    await page.waitForTimeout(400)
    await expect(ghost(page)).toBeHidden()
    await enter(page)

    settings = await openSettings(page)
    await settings.getByLabel('启用输入提示').click()
    await expect(settings.getByLabel('启用输入提示')).toBeChecked()
    await settings.getByRole('button', { name: '关闭' }).click()
    await type(page, 'echo on')
    await expect(ghost(page)).toBeVisible({ timeout: 10_000 })
    await page.keyboard.press('Escape')
    await enter(page)

    // —— 字号热生效：字号变大后可见列数减少 ——
    const beforeSize = await page.evaluate(() => (window as unknown as { __termSize?: { cols: number } }).__termSize)
    settings = await openSettings(page)
    await settings.getByRole('tab', { name: '终端外观' }).click()
    const fontSize = settings.getByLabel('字号')
    await fontSize.fill('20')
    await fontSize.blur()
    await settings.getByRole('button', { name: '关闭' }).click()
    await expect
      .poll(async () => (await page.evaluate(() => (window as unknown as { __termSize?: { cols: number } }).__termSize))?.cols ?? 0, {
        timeout: 10_000,
      })
      .toBeLessThan(beforeSize?.cols ?? 0)

    // —— 片段来源 + 登录脚本（下次连接生效）——
    settings = await openSettings(page)
    await settings.getByLabel('用户片段（每行一条，可作为补全候选）').fill('docker compose up -d')
    await settings.getByLabel('用户片段（每行一条，可作为补全候选）').blur()
    await settings.getByRole('tab', { name: '初始化命令' }).click()
    await settings.getByRole('button', { name: '填入 OSC 7 钩子模板' }).click()
    const init = settings.getByRole('textbox', { name: '初始化命令' })
    await expect(init).toHaveValue(/PROMPT_COMMAND/)
    await init.fill('echo init-marker')
    await init.blur()
    await settings.getByRole('button', { name: '关闭' }).click()

    await type(page, 'docker co')
    await expect(ghost(page)).toBeVisible({ timeout: 10_000 })
    await expect(ghost(page)).toHaveText('mpose up -d')
    await page.keyboard.press('Escape')

    // 新标签连接同一主机：登录脚本执行后能看到 marker。
    await page.getByRole('button', { name: '新建会话' }).click()
    await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: /imported-box/ }).click()
    const passwordDialog = page.getByRole('dialog', { name: '输入密码' })
    await expect(passwordDialog).toBeVisible({ timeout: 10_000 })
    await passwordDialog.getByLabel('密码').fill('test-password')
    await passwordDialog.getByRole('button', { name: '连接' }).click()
    // 启动时的本地标签 + 两个 SSH 标签。
    await expect(page.getByRole('tab')).toHaveCount(3)
    await expect(activeRows(page)).toContainText('init-marker', { timeout: 20_000 })

    // —— 缓冲区搜索与清屏 ——
    await type(page, 'echo unique-needle')
    await enter(page)
    await expect(activeRows(page)).toContainText('unique-needle')
    const beforeSearch = await terminalTheme(page)
    await page.keyboard.press('Control+f')
    const searchInput = page.getByRole('textbox', { name: '搜索缓冲区' })
    await expect(searchInput).toBeVisible()
    // 只打开面板、没有查询：不动选区色。
    expect(await terminalTheme(page)).toEqual(beforeSearch)
    await searchInput.fill('unique-needle')
    // 当前命中换成黄色底 + 深色字（搜索期临时替换选区色）。
    await expect
      .poll(() => terminalTheme(page), { timeout: 10_000 })
      .toEqual({ selectionBackground: '#ffd400', selectionForeground: '#111318' })
    await expect(page.locator('.terminal-layer--active .terminal-search__empty')).toHaveCount(0)
    // 清空查询：恢复原选区色，并清掉命中处的选中。
    await searchInput.fill('')
    await expect.poll(() => terminalTheme(page), { timeout: 10_000 }).toEqual(beforeSearch)
    expect(await hasSelection(page)).toBe(false)
    await page.getByRole('button', { name: '清空缓冲区' }).click()
    await expect(activeRows(page)).not.toContainText('unique-needle')

    // —— 已知主机入口在设置里 ——
    settings = await openSettings(page)
    await settings.getByRole('button', { name: '已知主机' }).click()
    const known = page.getByRole('dialog', { name: '已知主机' })
    await expect(known.getByText('[127.0.0.1]:')).toBeVisible()
    await known.getByRole('button', { name: '关闭' }).click()
  } finally {
    await app.close()
  }

  // —— 重启应用后设置仍然保留 ——
  const saved = JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8')) as {
    fontSize: number
    snippets: string[]
    initCommands: Record<string, string>
  }
  expect(saved.fontSize).toBe(20)
  expect(saved.snippets).toContain('docker compose up -d')
  expect(Object.values(saved.initCommands)).toContain('echo init-marker')

  app = await launch()
  try {
    const page = await app.firstWindow()
    const settings = await openSettings(page)
    await expect(settings.getByLabel('用户片段（每行一条，可作为补全候选）')).toHaveValue('docker compose up -d')
    await settings.getByRole('tab', { name: '终端外观' }).click()
    await expect(settings.getByLabel('字号')).toHaveValue('20')
  } finally {
    await app.close()
  }
})
