import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { startTestSshServer, type TestServer, type TestShellControls } from '../fixtures/ssh-server'

type Harness = {
  app: ElectronApplication
  page: Page
  server: TestServer
  userData: string
  close: () => Promise<void>
}

async function openHarness(controls: TestShellControls, snippets: string[]): Promise<Harness> {
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-hints-persistent-'))
  const server = await startTestSshServer({ shell: controls })
  await mkdir(join(userData, '.ssh'), { recursive: true })
  await writeFile(
    join(userData, '.ssh', 'config'),
    ['Host imported-box', '  HostName 127.0.0.1', `  Port ${server.port}`, '  User tester', ''].join('\n'),
    'utf8',
  )
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ localShell: 'cmd.exe', snippets }), 'utf8')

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
  const page = await app.firstWindow()
  await connect(page)

  return {
    app,
    page,
    server,
    userData,
    close: async () => {
      await app.close()
      await server.close()
      await rm(userData, { recursive: true, force: true })
    },
  }
}

function ghost(page: Page) {
  return page.locator('.terminal-layer--active .hint-ghost')
}

function popover(page: Page) {
  return page.locator('.terminal-layer--active [data-testid="completion-popover"]')
}

type DebugTerm = {
  rows: number
  buffer: {
    active: {
      cursorX: number
      cursorY: number
      baseY: number
      getLine: (y: number) => { translateToString: (trimRight: boolean) => string } | undefined
    }
  }
}

async function currentLine(page: Page): Promise<string> {
  return page.evaluate(() => {
    const term = (window as unknown as { __term?: DebugTerm }).__term
    if (!term) return ''
    const buffer = term.buffer.active
    return (buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true) ?? '').trimEnd()
  })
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
  await page.waitForTimeout(220)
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
  await expect(page.locator('.terminal-layer--active .xterm-rows')).toContainText('$', { timeout: 20_000 })
}

async function historyCommands(userData: string): Promise<string[]> {
  const text = await readFile(join(userData, 'history.jsonl'), 'utf8').catch(() => '')
  return text
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => (JSON.parse(line) as { command?: string }).command ?? '')
}

test('SSH 继续键入不等回显也不断档，回显失配/超时后隐藏且终端仍可用', async () => {
  test.setTimeout(180_000)
  const controls: TestShellControls = { lineEditing: true }
  const harness = await openHarness(controls, ['docker ps'])
  const { page } = harness
  try {
    await type(page, 'doc')
    await expect(ghost(page)).toHaveText('ker ps', { timeout: 10_000 })

    controls.delayNextEchoMs = 1200
    await type(page, 'k')
    await expect(ghost(page)).toBeVisible()
    await expect(ghost(page)).toHaveText('er ps')
    await expect.poll(() => currentLine(page), { timeout: 5_000 }).toContain('dock')
    await expect(ghost(page)).toHaveText('er ps')

    controls.mismatchNextEcho = true
    await type(page, 'e')
    await expect(ghost(page)).toBeHidden({ timeout: 5_000 })
    await enter(page)

    await type(page, 'doc')
    await expect(ghost(page)).toHaveText('ker ps', { timeout: 10_000 })
    controls.delayNextEchoMs = 1000
    await type(page, 'k')
    await expect(ghost(page)).toHaveText('er ps')
    await expect(ghost(page)).toBeHidden({ timeout: 5_000 })
    await page.waitForTimeout(1100)
  } finally {
    await harness.close()
  }
})

test('SSH 历史翻动、退格/Delete、光标移动、Ctrl+U 与 Esc 后远端 Tab 改写后提示自动恢复', async () => {
  test.setTimeout(180_000)
  const controls: TestShellControls = {
    lineEditing: true,
    history: ['deploy prod'],
    completions: { 'git co': 'git commit' },
  }
  const harness = await openHarness(controls, [
    'docker ps',
    'deploy production',
    'git config',
    'git commit --amend',
  ])
  const { page } = harness
  try {
    await focusTerminal(page)
    await page.keyboard.press('ArrowUp')
    await expect(ghost(page)).toHaveText('uction', { timeout: 10_000 })
    await expect(popover(page)).toBeHidden()
    await enter(page)

    await type(page, 'dock')
    await expect(ghost(page)).toHaveText('er ps', { timeout: 10_000 })
    await page.keyboard.press('Backspace')
    await expect(ghost(page)).toHaveText('ker ps')
    await page.keyboard.press('Delete')
    await expect(ghost(page)).toHaveText('ker ps')
    await expect.poll(() => currentLine(page), { timeout: 5_000 }).toContain('doc')

    await page.keyboard.press('ArrowLeft')
    await expect(ghost(page)).toBeHidden()
    await expect.poll(() => currentLine(page), { timeout: 5_000 }).toContain('doc')
    await page.keyboard.press('ArrowRight')
    await expect(ghost(page)).toHaveText('ker ps', { timeout: 10_000 })

    await page.keyboard.press('Control+u')
    await expect(ghost(page)).toBeHidden({ timeout: 5_000 })
    await type(page, 'deploy prod')
    await expect(ghost(page)).toHaveText('uction', { timeout: 10_000 })
    await enter(page)

    await type(page, 'git co')
    await expect(popover(page)).toBeVisible({ timeout: 10_000 })
    await expect(ghost(page)).toBeHidden()
    await expect(popover(page).getByTestId('completion-item-0')).toContainText('git config')
    await expect(popover(page).getByTestId('completion-item-1')).toContainText('git commit --amend')
    // 浮层展开时 ↓ 只移动本地高亮，不触发远端历史翻动。
    await page.keyboard.press('ArrowDown')
    await expect(popover(page).getByTestId('completion-item-1')).toHaveAttribute('aria-selected', 'true')
    await expect.poll(() => currentLine(page), { timeout: 5_000 }).toContain('git co')
    // Esc 关闭当前行浮层且不发送字节；之后 Tab 才交还远端 shell，由远端补全改写输入行。
    await page.keyboard.press('Escape')
    await expect(popover(page)).toBeHidden()
    await expect(ghost(page)).toBeHidden()
    await expect.poll(() => currentLine(page), { timeout: 5_000 }).toContain('git co')
    // 远程 Tab 透传走 xterm 的 input 通路；真实按下 Tab 时浏览器可能先把焦点移走。
    await page.evaluate(() => {
      const term = (window as unknown as { __term?: { input: (data: string, wasUserInput?: boolean) => void } }).__term
      term?.input('\t', true)
    })
    await expect.poll(() => ghost(page).textContent(), { timeout: 10_000 }).toBe(' --amend')
    await expect(popover(page)).toBeHidden()
    await expect.poll(() => currentLine(page), { timeout: 5_000 }).toContain('git commit')

    const commands = await historyCommands(harness.userData)
    expect(commands).not.toContain('deploy prod')
    expect(commands).not.toContain('git co')
  } finally {
    await harness.close()
  }
})

test('SSH 回显关闭、密码与全屏程序不提示，未回显内容不会写入历史', async () => {
  test.setTimeout(180_000)
  const controls: TestShellControls = { lineEditing: true }
  const harness = await openHarness(controls, ['docker ps', 'docker secret'])
  const { page } = harness
  try {
    await type(page, 'stty -echo')
    await enter(page)

    await type(page, 'dock')
    await page.waitForTimeout(450)
    await expect(ghost(page)).toBeHidden()
    await expect(popover(page)).toBeHidden()
    await enter(page)

    await type(page, 'stty echo')
    await enter(page)

    await type(page, 'doc')
    await expect(popover(page)).toBeVisible({ timeout: 10_000 })
    await expect(ghost(page)).toBeHidden()
    await expect(popover(page).getByTestId('completion-item-0')).toContainText('docker ps')
    await expect(popover(page).getByTestId('completion-item-1')).toContainText('docker secret')

    await enter(page)
    await type(page, '__alt__')
    await enter(page)
    await type(page, 'docker s')
    await page.waitForTimeout(250)
    await expect(ghost(page)).toBeHidden()
    await enter(page)

    const commands = await historyCommands(harness.userData)
    expect(commands).not.toContain('dock')
    expect(commands).not.toContain('stty echo')
    expect(commands).not.toContain('docker s')
  } finally {
    await harness.close()
  }
})
