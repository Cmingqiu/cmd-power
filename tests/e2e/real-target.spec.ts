import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { chooseOption } from '../helpers/select'

/**
 * 真实 Linux 目标上的验收（tasks 2.2 / 2.6 / 7.3 的一部分）。
 * 默认跳过；需要一台已准备好的 Linux 主机：
 *   CMDPOWER_REAL_HOST / CMDPOWER_REAL_PORT / CMDPOWER_REAL_USER / CMDPOWER_REAL_PASSWORD
 * 目标机要求：bash、vim、htop、C.UTF-8 locale，且 /tmp/cmdpower-accept 下已预置
 * big-5000 / big-20000 目录与 note.txt。
 */
const REAL_HOST = process.env.CMDPOWER_REAL_HOST
const REAL_PORT = process.env.CMDPOWER_REAL_PORT ?? '22'
const REAL_USER = process.env.CMDPOWER_REAL_USER ?? 'root'
const REAL_PASSWORD = process.env.CMDPOWER_REAL_PASSWORD ?? ''
const HAS_TARGET = Boolean(REAL_HOST && REAL_PASSWORD)

test.use({ trace: 'off' })

let userData: string

function activeRows(page: Page) {
  return page.locator('.terminal-layer--active .xterm-rows')
}

function activePanel(page: Page) {
  return page.locator('[data-testid="files-pane"][aria-hidden="false"]')
}

async function type(page: Page, text: string): Promise<void> {
  await page.locator('.terminal-layer--active .xterm-helper-textarea').focus()
  await page.keyboard.type(text)
}

async function enter(page: Page): Promise<void> {
  await page.locator('.terminal-layer--active .xterm-helper-textarea').focus()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(200)
}

async function bufferType(page: Page): Promise<string | undefined> {
  return await page.evaluate(
    () =>
      (window as unknown as { __term?: { buffer: { active: { type: string } } } }).__term?.buffer.active.type,
  )
}

async function connect(page: Page): Promise<void> {
  await page.getByRole('button', { name: '主机' }).click()
  const dialog = page.getByRole('dialog', { name: '主机管理' })
  let hostButton = dialog.getByRole('button', { name: /real-target/ })
  if ((await hostButton.count()) === 0) {
    await dialog.getByLabel('名称').fill('real-target')
    await dialog.getByLabel('地址').fill(REAL_HOST ?? '')
    await dialog.getByLabel('端口').fill(REAL_PORT)
    await dialog.getByLabel('用户').fill(REAL_USER)
    await dialog.getByLabel('密码', { exact: true }).fill(REAL_PASSWORD)
    await dialog.getByRole('button', { name: '添加主机' }).click()
    hostButton = dialog.getByRole('button', { name: /real-target/ })
  }
  await hostButton.click()

  // 首次连接要确认主机密钥；同一 userData 的后续测试已记录，直接连。
  const hostKeyDialog = page.getByRole('dialog', { name: '确认服务器指纹' })
  const promptVisible = await hostKeyDialog
    .waitFor({ state: 'visible', timeout: 10_000 })
    .then(() => true)
    .catch(() => false)
  if (promptVisible) await hostKeyDialog.getByRole('button', { name: '信任并继续' }).click()
  await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 30_000 })
}

test.beforeAll(async () => {
  userData = await mkdtemp(join(tmpdir(), 'cmdpower-real-'))
})

test.afterAll(async () => {
  await rm(userData, { recursive: true, force: true })
})

test('真实 Linux：tmux 嵌套、连续方向键、双标签并行输出', async () => {
  test.skip(!HAS_TARGET, '未提供 CMDPOWER_REAL_* 或目标机密码，跳过真实 Linux 验收')
  test.setTimeout(300_000)

  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      USERPROFILE: userData,
      HOME: userData,
    },
  })

  try {
    const page = await app.firstWindow()
    await connect(page)

    // —— 连续方向键：按键不丢、提示静默、随后命令仍可执行 ——
    await type(page, 'ping host-a')
    await enter(page)
    await type(page, 'ping ho')
    await expect(page.locator('.hint-ghost')).toBeVisible({ timeout: 15_000 })
    for (let index = 0; index < 15; index += 1) {
      await page.locator('.terminal-layer--active .xterm-helper-textarea').focus()
      await page.keyboard.press('ArrowLeft')
    }
    await expect(page.locator('.hint-ghost')).toBeHidden({ timeout: 10_000 })
    await page.locator('.terminal-layer--active .xterm-helper-textarea').focus()
    await page.keyboard.press('Control+c')
    await enter(page)
    await type(page, "printf 'after-arrows\\n'")
    await enter(page)
    await expect(activeRows(page)).toContainText('after-arrows', { timeout: 15_000 })

    // —— tmux：进入 alternate，分屏执行命令，detach 后回到 normal，会话仍在 ——
    await type(page, 'tmux new-session -s cmdpower-test')
    await enter(page)
    await expect.poll(() => bufferType(page), { timeout: 20_000 }).toBe('alternate')
    await page.locator('.terminal-layer--active .xterm-helper-textarea').focus()
    await page.keyboard.press('Control+b')
    await page.keyboard.press('"')
    await page.waitForTimeout(500)
    await type(page, "printf 'pane-ok\\n'")
    await enter(page)
    await expect(activeRows(page)).toContainText('pane-ok', { timeout: 15_000 })
    await page.locator('.terminal-layer--active .xterm-helper-textarea').focus()
    await page.keyboard.press('Control+b')
    await page.keyboard.press('d')
    await expect.poll(() => bufferType(page), { timeout: 20_000 }).toBe('normal')
    await type(page, 'tmux ls')
    await enter(page)
    await expect(activeRows(page)).toContainText('cmdpower-test', { timeout: 15_000 })
    await type(page, 'tmux kill-session -t cmdpower-test')
    await enter(page)

    // —— 双标签并行输出：标签一持续输出，标签二仍能执行命令 ——
    await type(page, 'yes | head -c 2000000')
    await enter(page)
    await page.getByRole('button', { name: '新建会话' }).click()
    await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: /real-target/ }).click()
    await expect(page.getByRole('tab')).toHaveCount(3)
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 30_000 })
    await type(page, "printf 'tab2-alive\\n'")
    await enter(page)
    await expect(activeRows(page)).toContainText('tab2-alive', { timeout: 30_000 })
  } finally {
    await app.close()
  }
})

test('真实 Linux：10MB 高频输出后仍可输入', async () => {
  test.skip(!HAS_TARGET, '未提供 CMDPOWER_REAL_* 或目标机密码，跳过真实 Linux 验收')
  test.setTimeout(600_000)

  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      USERPROFILE: userData,
      HOME: userData,
    },
  })

  try {
    const page = await app.firstWindow()
    await connect(page)
    const started = Date.now()
    await type(page, 'yes | head -c 10000000')
    await enter(page)
    await type(page, "printf 'after-10mb\\n'")
    await enter(page)
    await expect(activeRows(page)).toContainText('after-10mb', { timeout: 540_000 })
    console.log(`perf: 10MB 高频输出链路耗时 ${Date.now() - started}ms`)
    // 输出结束后仍能继续输入与执行。
    await type(page, "printf 'still-alive\\n'")
    await enter(page)
    await expect(activeRows(page)).toContainText('still-alive', { timeout: 30_000 })
  } finally {
    await app.close()
  }
})

test('真实 Linux：中文、vim/htop 全屏、OSC 7 跟随、大目录', async () => {
  test.skip(!HAS_TARGET, '未提供 CMDPOWER_REAL_* 或目标机密码，跳过真实 Linux 验收')
  test.setTimeout(300_000)

  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      USERPROFILE: userData,
      HOME: userData,
    },
  })

  try {
    const page = await app.firstWindow()
    await connect(page)

    // —— 中文与 UTF-8 ——
    await type(page, "printf '中文验收\\n'")
    await enter(page)
    await expect(activeRows(page)).toContainText('中文验收', { timeout: 15_000 })

    // —— vim：进入 alternate buffer，按键由远端程序响应，:q! 退出 ——
    await type(page, 'vim /tmp/cmdpower-accept/note.txt')
    await enter(page)
    await expect.poll(() => bufferType(page), { timeout: 20_000 }).toBe('alternate')
    await expect(activeRows(page)).toContainText('hello cmdpower', { timeout: 15_000 })
    await type(page, ':q!')
    await enter(page)
    await expect.poll(() => bufferType(page), { timeout: 20_000 }).toBe('normal')

    // —— htop：全屏程序，q 退出 ——
    await type(page, 'htop')
    await enter(page)
    await expect.poll(() => bufferType(page), { timeout: 20_000 }).toBe('alternate')
    await page.waitForTimeout(1000)
    await page.locator('.terminal-layer--active .xterm-helper-textarea').focus()
    await page.keyboard.press('q')
    await expect.poll(() => bufferType(page), { timeout: 20_000 }).toBe('normal')

    // —— 登录脚本里的 OSC 7 钩子：新标签连接后 cd 驱动文件面板跟随 ——
    await page.getByRole('button', { name: '设置' }).click()
    const settings = page.getByRole('dialog', { name: '设置' })
    await settings.getByRole('tab', { name: '初始化命令' }).click()
    await chooseOption(page, settings.getByLabel('初始化命令主机'), 'real-target')
    await settings.getByRole('button', { name: '填入 OSC 7 钩子模板' }).click()
    const initBox = settings.getByRole('textbox', { name: '初始化命令' })
    await initBox.click()
    await expect(initBox).toHaveValue(/PROMPT_COMMAND/)
    await initBox.blur()
    // 确认初始化命令确实落盘，否则后面的新标签不会带上 OSC 7 钩子。
    await expect
      .poll(async () => await readFile(join(userData, 'settings.json'), 'utf8').catch(() => ''), { timeout: 10_000 })
      .toContain('PROMPT_COMMAND')
    await settings.getByRole('button', { name: '关闭' }).click()

    await page.getByRole('button', { name: '新建会话' }).click()
    await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: /real-target/ }).click()
    await expect(page.getByRole('tab')).toHaveCount(3)
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 30_000 })

    await type(page, 'cd /tmp/cmdpower-accept')
    await enter(page)
    await expect(activePanel(page).getByText('跟随 /tmp/cmdpower-accept')).toBeVisible({ timeout: 15_000 })
    await expect(activePanel(page).getByTestId('tree-row-/tmp/cmdpower-accept/big-5000')).toBeVisible({ timeout: 15_000 })

    // —— 20000 项目录：面板可用、终端仍可输入 ——
    const started = Date.now()
    await type(page, 'cd /tmp/cmdpower-accept/big-20000')
    await enter(page)
    await expect(activePanel(page).getByText('跟随 /tmp/cmdpower-accept/big-20000')).toBeVisible({ timeout: 20_000 })
    await expect.poll(async () => await activePanel(page).locator('.file-row').count(), { timeout: 30_000 }).toBeGreaterThan(10)
    test.info().annotations.push({ type: 'perf', description: `20000 项目录展开耗时 ${Date.now() - started}ms` })
    await type(page, "printf 'still-responsive\\n'")
    await enter(page)
    await expect(activeRows(page)).toContainText('still-responsive', { timeout: 15_000 })

    // —— 符号链接环：标注为链接，不自动展开 ——
    await type(page, 'cd /tmp/cmdpower-accept')
    await enter(page)
    const linkRow = activePanel(page).getByTestId('tree-row-/tmp/cmdpower-accept/link-loop')
    await expect(linkRow).toBeVisible({ timeout: 15_000 })
    await expect(linkRow).toHaveClass(/file-row--other/)
    // —— 窗口 resize：PTY 尺寸同步给远端（用 stty size 交叉验证）——
    const beforeResize = await page.evaluate(
      () => (window as unknown as { __termSize?: { cols: number; rows: number } }).__termSize,
    )
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1000, 700)
    })
    await page.waitForTimeout(800)
    const afterResize = await page.evaluate(
      () => (window as unknown as { __termSize?: { cols: number; rows: number } }).__termSize,
    )
    expect(afterResize).toBeTruthy()
    expect(afterResize?.cols).not.toBe(beforeResize?.cols)
    await type(page, 'stty size')
    await enter(page)
    await expect(activeRows(page)).toContainText(`${afterResize?.rows} ${afterResize?.cols}`, { timeout: 15_000 })

    // —— 高频输出：自动验收用 2MB（DOM 渲染器下 10MB 过慢，10MB/输入不阻塞留作人工按清单验证）——
    const floodStarted = Date.now()
    await type(page, 'yes | head -c 2000000')
    await enter(page)
    await type(page, "printf 'after-flood\\n'")
    await enter(page)
    await expect(activeRows(page)).toContainText('after-flood', { timeout: 120_000 })
    console.log(`perf: 2MB 高频输出链路耗时 ${Date.now() - floodStarted}ms`)
  } finally {
    await app.close()
  }
})
