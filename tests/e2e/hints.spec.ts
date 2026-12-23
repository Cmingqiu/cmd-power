import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type Page } from '@playwright/test'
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

function popover(page: Page) {
  return page.locator('.terminal-layer--active [data-testid="completion-popover"]')
}

function completionItem(page: Page, index: number) {
  return page.locator(`.terminal-layer--active [data-testid="completion-item-${index}"]`)
}

type DebugTerm = {
  rows: number
  buffer: {
    active: {
      cursorY: number
      baseY: number
      viewportY: number
      getLine: (y: number) => { translateToString: (trimRight: boolean) => string } | undefined
    }
  }
}

/** 读活动终端光标所在行的可见文本；用来断言接受/Esc/Enter 后输入行到底变成了什么。 */
async function currentLine(page: Page): Promise<string> {
  return page.evaluate(() => {
    const term = (window as unknown as { __term?: DebugTerm }).__term
    if (!term) return ''
    const buffer = term.buffer.active
    return (buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true) ?? '').trimEnd()
  })
}

type GhostGeometry = {
  rowTop: number
  rowHeight: number
  ghostTop: number
  ghostBottom: number
  ghostHeight: number
  lineHeight: number
  color: string
  opacity: string
}

/** 虚影与输入行垂直对齐：行框与单元格同高同顶，颜色/透明度保持现有样式。 */
async function ghostGeometry(page: Page): Promise<GhostGeometry> {
  const geometry = await page.evaluate(() => {
    const term = (window as unknown as { __term?: DebugTerm }).__term
    const layer = document.querySelector('.terminal-layer--active')
    const screen = layer?.querySelector('.xterm-screen')
    const ghost = layer?.querySelector('.hint-ghost')
    if (!term || !(screen instanceof HTMLElement) || !(ghost instanceof HTMLElement)) return null
    const buffer = term.buffer.active
    const row = buffer.cursorY + buffer.baseY - buffer.viewportY
    const screenRect = screen.getBoundingClientRect()
    const ghostRect = ghost.getBoundingClientRect()
    const rowHeight = screenRect.height / term.rows
    const style = getComputedStyle(ghost)
    return {
      rowTop: screenRect.top + row * rowHeight,
      rowHeight,
      ghostTop: ghostRect.top,
      ghostBottom: ghostRect.bottom,
      ghostHeight: ghostRect.height,
      lineHeight: Number.parseFloat(style.lineHeight),
      color: style.color,
      opacity: style.opacity,
    }
  })
  if (!geometry) throw new Error('拿不到虚影或终端的几何信息')
  return geometry
}

async function expectGhostAlignedWithInputRow(page: Page): Promise<void> {
  const geometry = await ghostGeometry(page)
  const rowCenter = geometry.rowTop + geometry.rowHeight / 2
  const ghostCenter = (geometry.ghostTop + geometry.ghostBottom) / 2
  expect(Math.abs(geometry.ghostTop - geometry.rowTop)).toBeLessThanOrEqual(1)
  expect(Math.abs(geometry.ghostHeight - geometry.rowHeight)).toBeLessThanOrEqual(1)
  expect(Math.abs(geometry.lineHeight - geometry.rowHeight)).toBeLessThanOrEqual(1)
  expect(Math.abs(ghostCenter - rowCenter)).toBeLessThanOrEqual(1)
  // 虚影消费弱化墨色令牌 --ink-3，透明度保持 0.85。
  expect(geometry.color).toBe('rgb(139, 151, 165)')
  expect(geometry.opacity).toBe('0.85')
}

type PopoverGeometry = {
  rowTop: number
  rowBottom: number
  popTop: number
  popBottom: number
  popLeft: number
  popRight: number
  screenTop: number
  screenLeft: number
  screenRight: number
  screenBottom: number
}

async function popoverGeometry(page: Page): Promise<PopoverGeometry> {
  const geometry = await page.evaluate(() => {
    const term = (window as unknown as { __term?: DebugTerm }).__term
    const layer = document.querySelector('.terminal-layer--active')
    const screen = layer?.querySelector('.xterm-screen')
    const pop = layer?.querySelector('[data-testid="completion-popover"]')
    if (!term || !(screen instanceof HTMLElement) || !(pop instanceof HTMLElement)) return null
    const buffer = term.buffer.active
    const row = buffer.cursorY + buffer.baseY - buffer.viewportY
    const screenRect = screen.getBoundingClientRect()
    const popRect = pop.getBoundingClientRect()
    const rowHeight = screenRect.height / term.rows
    const rowTop = screenRect.top + row * rowHeight
    return {
      rowTop,
      rowBottom: rowTop + rowHeight,
      popTop: popRect.top,
      popBottom: popRect.bottom,
      popLeft: popRect.left,
      popRight: popRect.right,
      screenTop: screenRect.top,
      screenLeft: screenRect.left,
      screenRight: screenRect.right,
      screenBottom: screenRect.bottom,
    }
  })
  if (!geometry) throw new Error('拿不到浮层或终端的几何信息')
  return geometry
}

/**
 * 浮层必须整块落在终端屏幕内，且与正在编辑的输入行带不重叠。
 * 常规情况锚在输入行上方；仅当输入行贴近终端顶部、上方放不下时翻到下方（不与输入行重叠）。
 */
async function expectPopoverInsideTerminal(page: Page): Promise<PopoverGeometry> {
  const box = await popoverGeometry(page)
  // 完全位于输入行上方，或完全位于输入行下方。
  expect(box.popBottom <= box.rowTop || box.popTop >= box.rowBottom).toBe(true)
  expect(box.popTop).toBeGreaterThanOrEqual(box.screenTop)
  expect(box.popLeft).toBeGreaterThanOrEqual(box.screenLeft)
  expect(box.popRight).toBeLessThanOrEqual(box.screenRight)
  expect(box.popBottom).toBeLessThanOrEqual(box.screenBottom)
  return box
}

/** 输入行上方空间充足的常规场景：浮层必须锚在输入行上方。 */
async function expectPopoverAboveInput(page: Page): Promise<PopoverGeometry> {
  const box = await expectPopoverInsideTerminal(page)
  expect(box.popBottom).toBeLessThanOrEqual(box.rowTop)
  return box
}

/** 候选列表必须内部滚动：overflow-y:auto 且内容高于容器。 */
async function expectListScrolls(page: Page): Promise<void> {
  const scroll = await page.evaluate(() => {
    const layer = document.querySelector('.terminal-layer--active')
    const el = layer?.querySelector('.completion-popover__list')
    if (!(el instanceof HTMLElement)) return null
    return { overflowY: getComputedStyle(el).overflowY, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }
  })
  expect(scroll).not.toBeNull()
  expect(scroll?.overflowY).toBe('auto')
  expect(scroll!.scrollHeight).toBeGreaterThan(scroll!.clientHeight)
}

/** 通过设置对话框切换输入提示总开关（受控 checkbox 要等 IPC 写完并回流）。 */
async function setHintsEnabled(page: Page, enabled: boolean): Promise<void> {
  await page.getByRole('button', { name: '设置' }).click()
  const dialog = page.getByRole('dialog', { name: '设置' })
  await expect(dialog).toBeVisible()
  const toggle = dialog.getByLabel('启用输入提示')
  if ((await toggle.isChecked()) !== enabled) {
    await toggle.click()
    if (enabled) await expect(toggle).toBeChecked()
    else await expect(toggle).not.toBeChecked()
  }
  await dialog.getByRole('button', { name: '关闭' }).click()
  await expect(dialog).toBeHidden()
}

async function focusTerminal(page: Page): Promise<void> {
  // 键盘事件必须落到 xterm 的隐藏输入框上；点屏幕不一定能让它获得焦点。
  await page.locator('.terminal-layer--active .xterm-helper-textarea').focus()
}

async function type(page: Page, text: string): Promise<void> {
  await focusTerminal(page)
  await page.keyboard.type(text)
}

async function enter(page: Page): Promise<void> {
  await focusTerminal(page)
  await page.keyboard.press('Enter')
  // 等远端把提示符回显完再继续敲；否则回显对齐模型会把后来才到的提示符当成不一致。
  await page.waitForTimeout(200)
}

/** 直接往指定标签的数据面端口写输入，避免依赖键盘焦点。 */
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

async function waitForPortCount(page: Page, count: number): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __termPorts?: MessagePort[] }).__termPorts?.length ?? 0), {
      timeout: 20_000,
    })
    .toBeGreaterThanOrEqual(count)
}

/** 本地终端用例（不连 SSH）：等 cmd 提示符稳定再输入。 */
async function waitForLocalPrompt(page: Page): Promise<void> {
  await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
  await waitForPortCount(page, 1)
  await expect(activeRows(page)).toContainText('>', { timeout: 20_000 })
}

async function connect(page: Page): Promise<void> {
  await page.getByRole('button', { name: '主机' }).click()
  await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: /imported-box/ }).click()
  const passwordDialog = page.getByRole('dialog', { name: '输入密码' })
  await expect(passwordDialog).toBeVisible({ timeout: 10_000 })
  await passwordDialog.getByLabel('密码').fill('test-password')
  await passwordDialog.getByRole('button', { name: '连接' }).click()
  const hostKeyDialog = page.getByRole('dialog', { name: '确认服务器指纹' })
  // 第一台主机首次连接要确认指纹；后续测试里同主机已记录，就不会再弹。
  const promptVisible = await hostKeyDialog
    .waitFor({ state: 'visible', timeout: 8_000 })
    .then(() => true)
    .catch(() => false)
  if (promptVisible) await hostKeyDialog.getByRole('button', { name: '信任并继续' }).click()
  await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
}

async function historyText(): Promise<string> {
  return await readFile(join(userData, 'history.jsonl'), 'utf8').catch(() => '')
}

async function historyCommands(): Promise<string[]> {
  const text = await historyText()
  return text
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => (JSON.parse(line) as { command?: string }).command ?? '')
}

test.beforeAll(async () => {
  userData = await mkdtemp(join(tmpdir(), 'cmdpower-hints-'))
  server = await startTestSshServer({
    sftp: new VirtualFs({
      '/etc': 'dir',
      '/var': 'dir',
      '/var/log': 'dir',
      '/var/log/syslog': 'line\n',
      '/var/my app': 'dir',
    }),
  })
  await mkdir(join(userData, '.ssh'), { recursive: true })
  await writeFile(
    join(userData, '.ssh', 'config'),
    ['Host imported-box', '  HostName 127.0.0.1', `  Port ${server.port}`, '  User tester', ''].join('\n'),
    'utf8',
  )
  // 本地终端用例用 cmd.exe 避开 PowerShell PSReadLine 的行内预测（它属于既有降级）。
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ localShell: 'cmd.exe' }), 'utf8')
})

// 会话恢复会把上一个用例的标签带进下一次启动；本文件只测输入提示，每个用例都从全新的本地终端开始。
test.beforeEach(async () => {
  await rm(join(userData, 'sessions.json'), { force: true })
})

test.afterAll(async () => {
  await server.close()
  await rm(userData, { recursive: true, force: true })
})

test('SSH 与本地共用候选浮层：↑↓ 选择、Tab/点击接受、Enter 原样回车、Esc 取消与历史入库', async () => {
  test.setTimeout(180_000)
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

    // 先建立一条历史：输入完整命令并回车，整行回显对齐后才入库。
    await type(page, 'echo one')
    await enter(page)
    await expect(activeRows(page)).toContainText('echo one')
    await expect.poll(historyText, { timeout: 10_000 }).toContain('echo one')

    // 唯一候选：只显示剩余部分的虚影，不展开浮层。
    await type(page, 'echo on')
    await expect(ghost(page)).toBeVisible({ timeout: 10_000 })
    await expect(ghost(page)).toHaveText('e')
    await expect(popover(page)).toBeHidden()
    await expectGhostAlignedWithInputRow(page)

    // Tab 接受：补全文本发到远端，远端没有收到 Tab 字节（否则这一行会多出制表符）。
    await page.keyboard.press('Tab')
    await expect(activeRows(page)).toContainText('echo one')
    await expect(ghost(page)).toBeHidden()
    await enter(page)

    // 多候选：SSH 与本地一样展开候选浮层并隐藏虚影；最近的 echo only 排第一，echo one 排第二。
    await type(page, 'echo only')
    await enter(page)
    await expect.poll(historyText, { timeout: 10_000 }).toContain('echo only')

    await type(page, 'echo on')
    const list = popover(page)
    await expect(list).toBeVisible({ timeout: 10_000 })
    await expect(ghost(page)).toBeHidden()
    await expect(completionItem(page, 0)).toContainText('echo only')
    await expect(completionItem(page, 1)).toContainText('echo one')
    await expect(completionItem(page, 0)).toHaveAttribute('aria-selected', 'true')
    await expect(completionItem(page, 0).locator('mark')).toContainText('on')
    await expectPopoverAboveInput(page)

    // ↑↓ 只移动本地高亮，不翻远端历史；Tab 只把高亮候选的剩余文本发给远端，不漏 Tab。
    await page.keyboard.press('ArrowDown')
    await expect(completionItem(page, 1)).toHaveAttribute('aria-selected', 'true')
    await expect(completionItem(page, 0)).toHaveAttribute('aria-selected', 'false')
    await expect.poll(() => currentLine(page)).toContain('echo on')
    await page.keyboard.press('Tab')
    await expect(list).toBeHidden()
    await expect(ghost(page)).toBeHidden()
    await expect.poll(async () => (await currentLine(page)).endsWith('echo one')).toBe(true)
    await enter(page)

    // 浮层展开时 Enter 仍原样执行当前输入；若误接受高亮项，历史里不会出现 echo on。
    await type(page, 'echo on')
    await expect(list).toBeVisible({ timeout: 10_000 })
    await enter(page)
    await expect(list).toBeHidden()
    await expect.poll(async () => (await historyCommands()).includes('echo on'), { timeout: 10_000 }).toBe(true)

    // 鼠标点击 SSH 候选与本地一致：接受后浮层关闭，焦点回到终端。
    await type(page, 'echo on')
    await expect(list).toBeVisible({ timeout: 10_000 })
    await expect(completionItem(page, 0)).toContainText('echo one')
    await completionItem(page, 0).click()
    await expect(list).toBeHidden()
    await expect.poll(async () => (await currentLine(page)).endsWith('echo one')).toBe(true)
    await expect(page.locator('.terminal-layer--active .xterm-helper-textarea')).toBeFocused()
    await enter(page)

    // Esc 取消：不发送字节，提示消失，输入内容保持原样。
    await type(page, 'ping host-a')
    await enter(page)
    await expect.poll(historyText, { timeout: 10_000 }).toContain('ping host-a')

    await type(page, 'ping ho')
    await expect(ghost(page)).toBeVisible({ timeout: 10_000 })
    await expect(ghost(page)).toHaveText('st-a')
    await page.keyboard.press('Escape')
    await expect(ghost(page)).toBeHidden()
    await expect(activeRows(page)).toContainText('ping ho')
    await enter(page)

    // 回显关闭：不提示、不拦截按键，也绝不入库。
    await type(page, 'stty -echo')
    await enter(page)
    await type(page, 'secret-pass')
    await page.waitForTimeout(600)
    await expect(ghost(page)).toBeHidden()
    await enter(page)
    await type(page, 'stty echo')
    await enter(page)

    const stored = await historyText()
    expect(stored).toContain('echo one')
    expect(stored).toContain('ping host-a')
    expect(stored).not.toContain('secret-pass')

    // 空格开头的命令不入库。
    await type(page, ' echo quiet')
    await enter(page)
    await page.waitForTimeout(300)
    expect(await historyText()).not.toContain('echo quiet')
  } finally {
    await app.close()
  }
})

test('SSH 退格与继续输入后提示恢复，无需回车', async () => {
  test.setTimeout(180_000)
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

    await type(page, 'docker ps')
    await enter(page)
    await expect.poll(historyText, { timeout: 10_000 }).toContain('docker ps')

    await type(page, 'doc')
    await expect(ghost(page)).toBeVisible({ timeout: 10_000 })
    await expect(ghost(page)).toHaveText('ker ps')
    await expectGhostAlignedWithInputRow(page)

    await page.keyboard.press('Backspace')
    await expect(ghost(page)).toBeVisible({ timeout: 10_000 })
    await expect(ghost(page)).toHaveText('cker ps')
    await expect.poll(() => currentLine(page)).toBe('$ do')

    await type(page, 'c')
    await expect(ghost(page)).toBeVisible({ timeout: 10_000 })
    await expect(ghost(page)).toHaveText('ker ps')
    await expect.poll(() => currentLine(page)).toBe('$ doc')

    await enter(page)
  } finally {
    await app.close()
  }
})

test('本地终端多候选浮层：↑↓ 选择、Tab/点击接受、Esc 关闭、Enter 原样回车', async () => {
  test.setTimeout(180_000)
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
    await waitForLocalPrompt(page)

    // 建立三条同前缀历史；后写入的排在前面。
    for (const command of ['cand one', 'cand two', 'cand three']) {
      await type(page, command)
      await enter(page)
    }

    const list = popover(page)

    // ↓ 选中第二项（cand two）后 Tab 接受高亮项：输入行被改写、浮层关闭。
    await type(page, 'cand t')
    await expect(list).toBeVisible({ timeout: 10_000 })
    await expect(ghost(page)).toBeHidden()
    await expect(completionItem(page, 0)).toContainText('cand three')
    await expect(completionItem(page, 1)).toContainText('cand two')
    await expect(completionItem(page, 0)).toHaveAttribute('aria-selected', 'true')
    await expect(completionItem(page, 1)).toHaveAttribute('aria-selected', 'false')
    // 有历史输出、输入行上方空间充足时，浮层锚在输入行上方。
    await expectPopoverAboveInput(page)
    await expect(completionItem(page, 0).locator('mark')).toHaveText('t')
    await page.keyboard.press('ArrowDown')
    await expect(completionItem(page, 1)).toHaveAttribute('aria-selected', 'true')
    await expect(completionItem(page, 0)).toHaveAttribute('aria-selected', 'false')
    await page.keyboard.press('Tab')
    await expect(list).toBeHidden()
    await expect(ghost(page)).toBeHidden()
    await expect.poll(async () => (await currentLine(page)).endsWith('cand two')).toBe(true)
    await enter(page)

    // 点击接受：mousedown 不抢焦点，接受后焦点仍在终端 textarea；此时 cand two 最近使用，排第一。
    await type(page, 'cand ')
    await expect(list).toBeVisible({ timeout: 10_000 })
    await expect(completionItem(page, 0)).toContainText('cand two')
    await expect(completionItem(page, 1)).toContainText('cand three')
    await completionItem(page, 1).click()
    await expect(list).toBeHidden()
    await expect.poll(async () => (await currentLine(page)).endsWith('cand three')).toBe(true)
    await expect(page.locator('.terminal-layer--active .xterm-helper-textarea')).toBeFocused()
    await enter(page)

    // Enter 原样执行当前输入，不替换成任何候选。
    await type(page, 'cand t')
    await expect(list).toBeVisible({ timeout: 10_000 })
    await expect(completionItem(page, 0)).toHaveAttribute('aria-selected', 'true')
    await enter(page)
    await expect(list).toBeHidden()
    await expect.poll(historyCommands, { timeout: 10_000 }).toContain('cand t')

    // Esc 关闭浮层：不发字节、输入不变；随后 Enter 提交的正是原文 `cand `。
    await type(page, 'cand ')
    await expect(list).toBeVisible({ timeout: 10_000 })
    await page.keyboard.press('Escape')
    await expect(list).toBeHidden()
    await expect(ghost(page)).toBeHidden()
    expect((await currentLine(page)).trimEnd().endsWith('cand')).toBe(true)
    await enter(page)
    await expect.poll(historyCommands, { timeout: 10_000 }).toContain('cand ')

    // 关闭输入提示：多候选（浮层）与唯一候选（虚影）都不出现。
    await setHintsEnabled(page, false)
    await type(page, 'cand ')
    await page.waitForTimeout(400)
    await expect(list).toBeHidden()
    await expect(ghost(page)).toBeHidden()
    await enter(page)
    await type(page, 'cand o')
    await page.waitForTimeout(400)
    await expect(ghost(page)).toBeHidden()
    await expect(list).toBeHidden()
    await enter(page)

    // 重新开启提示：唯一候选恢复虚影，多候选恢复浮层。
    await setHintsEnabled(page, true)
    await type(page, 'cand o')
    await expect(ghost(page)).toBeVisible({ timeout: 10_000 })
    await expect(ghost(page)).toHaveText('ne')
    await expect(list).toBeHidden()
    await page.keyboard.press('Escape')
    await enter(page)
    await type(page, 'cand ')
    await expect(list).toBeVisible({ timeout: 10_000 })
    await page.keyboard.press('Escape')
    await enter(page)
  } finally {
    await app.close()
  }
})

test('路径候选：按主机历史、目录补斜杠、含空格路径加引号后可直接执行', async () => {
  test.setTimeout(180_000)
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

    // 浏览 /var 与 /var/my app：这些路径成为本主机的路径历史。
    const panel = page.locator('[data-testid="files-pane"][aria-hidden="false"]')
    await panel.getByTestId('tree-row-/var').click()
    await expect(panel.getByTestId('tree-row-/var/my app')).toBeVisible({ timeout: 10_000 })
    await panel.getByTestId('tree-row-/var/my app').click()

    // 目录补斜杠：cd /var/lo → 虚影 g/
    await type(page, 'cd /var/lo')
    await expect(ghost(page)).toBeVisible({ timeout: 10_000 })
    await expect(ghost(page)).toHaveText('g/')
    await page.keyboard.press('Tab')
    await expect(activeRows(page)).toContainText('cd /var/log/')
    await expect(ghost(page)).toBeHidden()
    await enter(page)

    // 命令名位不出路径候选。
    await type(page, '/var')
    await expect(ghost(page)).toBeHidden()
    await enter(page)

    // 相对路径不猜：cd ../lo 不出候选。
    await type(page, 'cd ../lo')
    await expect(ghost(page)).toBeHidden()
    await enter(page)

    // 含空格的目录：接受后必须是可以直接执行的带引号命令。
    await type(page, 'cd /var/my')
    await expect(activeRows(page)).toContainText('cd /var/my')
    await expect(ghost(page)).toBeHidden()
    await page.keyboard.press('Tab')
    await expect(activeRows(page)).toContainText('cd "/var/my app/"')
    await expect(ghost(page)).toBeHidden()
    await enter(page)
  } finally {
    await app.close()
  }
})

test('虚影跟随滚动：光标离开视口时隐藏，滚回底部重新显示', async () => {
  test.setTimeout(180_000)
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

    // 制造足够的回滚内容，让光标能滚出视口。
    // 端口 0 是启动时的本地标签，这条 SSH 会话在端口 1。
    for (let index = 0; index < 60; index += 1) await sendToPort(page, 1, `tick-${index}\n`)
    await expect(activeRows(page)).toContainText('tick-59', { timeout: 10_000 })

    // 建立一条历史命令，保证这个用例单独运行时也有候选。
    await type(page, 'ping host-a')
    await enter(page)
    await expect.poll(historyText, { timeout: 10_000 }).toContain('ping host-a')

    await type(page, 'ping ho')
    await expect(ghost(page)).toBeVisible({ timeout: 10_000 })
    await expect(ghost(page)).toHaveText('st-a')

    // 滚到上方：光标不在视口内，虚影必须消失，避免留在错误位置。
    // xterm 的 scrollLines 正负方向与版本有关，先试一个方向，没滚动就试另一个。
    await page.evaluate(() => {
      const term = (window as unknown as {
        __term?: { scrollLines: (amount: number) => void; buffer: { active: { viewportY: number } } }
      }).__term
      if (!term) return
      const before = term.buffer.active.viewportY
      term.scrollLines(20)
      if (term.buffer.active.viewportY === before) term.scrollLines(-20)
    })
    await expect(ghost(page)).toBeHidden()

    // 滚回底部：光标重新可见，虚影恢复。
    await page.evaluate(() => {
      const term = (window as unknown as { __term?: { scrollToBottom: () => void } }).__term
      term?.scrollToBottom()
    })
    await expect(ghost(page)).toBeVisible()

    await page.keyboard.press('Escape')
    await enter(page)
  } finally {
    await app.close()
  }
})

test('本地终端候选浮层不遮挡输入行、不溢出终端：首行翻到下方，候选多时内部滚动并跟随滚动显隐', async () => {
  test.setTimeout(180_000)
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
    await waitForLocalPrompt(page)

    // 用用户片段造 20 个同前缀候选；把窗口压到最小高度，保证列表必须内部滚动。
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1100, 640))
    await page.getByRole('button', { name: '设置' }).click()
    const dialog = page.getByRole('dialog', { name: '设置' })
    await expect(dialog).toBeVisible()
    const snippets = dialog.getByLabel('用户片段（每行一条，可作为补全候选）')
    // 短前缀避免命令行在窄终端里折行：折行遇到底部滚动时 shell 会插入光标控制序列，属于既有回显降级边界。
    const lines = Array.from({ length: 20 }, (_, index) => `oc${String(index + 1).padStart(2, '0')}`)
    await snippets.fill(lines.join('\n'))
    await snippets.blur()
    await dialog.getByRole('button', { name: '关闭' }).click()
    await expect(dialog).toBeHidden()

    const list = popover(page)

    // 清屏让提示符位于首行：上方没有空间，浮层翻到输入行下方，仍不遮挡输入行、不越出终端，且内部滚动。
    await type(page, 'cls')
    await enter(page)
    await expect(activeRows(page)).toContainText('>', { timeout: 10_000 })
    await type(page, 'oc')
    await expect(list).toBeVisible({ timeout: 10_000 })
    await expect(ghost(page)).toBeHidden()
    await expect(completionItem(page, 0)).toContainText('oc01')
    await expect(completionItem(page, 19)).toBeAttached()
    const firstRow = await expectPopoverInsideTerminal(page)
    expect(firstRow.popTop).toBeGreaterThanOrEqual(firstRow.rowBottom)
    await expectListScrolls(page)
    await page.keyboard.press('Escape')
    await expect(list).toBeHidden()
    await enter(page)

    // 造足够回滚并把提示符推到屏幕底部：常规场景锚在输入行上方。
    await sendToPort(page, 0, Array.from({ length: 60 }, (_, index) => `echo tick-${index}\r`).join(''))
    await expect(activeRows(page)).toContainText('tick-59', { timeout: 10_000 })
    // 等 cmd 把所有命令处理完、提示符回到光标行再输入，避免键入回显与批量输出交错。
    await expect.poll(async () => (await currentLine(page)).trimEnd().endsWith('>'), { timeout: 15_000 }).toBe(true)
    await type(page, 'oc')
    await expect(list).toBeVisible({ timeout: 10_000 })
    await expectPopoverAboveInput(page)
    await expectListScrolls(page)

    // 键盘移到靠后的项：高亮项滚进列表视口，浮层仍不越界、不压输入行。
    for (let index = 0; index < 15; index += 1) await page.keyboard.press('ArrowDown')
    await expect(completionItem(page, 15)).toHaveAttribute('aria-selected', 'true')
    const visibility = await page.evaluate(() => {
      const layer = document.querySelector('.terminal-layer--active')
      const el = layer?.querySelector('.completion-popover__list')
      const item = layer?.querySelector('[data-testid="completion-item-15"]')
      if (!(el instanceof HTMLElement) || !(item instanceof HTMLElement)) return null
      const listRect = el.getBoundingClientRect()
      const itemRect = item.getBoundingClientRect()
      return { itemTop: itemRect.top, itemBottom: itemRect.bottom, listTop: listRect.top, listBottom: listRect.bottom }
    })
    expect(visibility).not.toBeNull()
    expect(visibility!.itemTop).toBeGreaterThanOrEqual(visibility!.listTop - 1)
    expect(visibility!.itemBottom).toBeLessThanOrEqual(visibility!.listBottom + 1)
    await expectPopoverAboveInput(page)

    // 终端滚离底部：输入行离开视口，浮层隐藏；滚回底部重新出现。
    await page.evaluate(() => {
      const term = (window as unknown as {
        __term?: { scrollLines: (amount: number) => void; buffer: { active: { viewportY: number } } }
      }).__term
      if (!term) return
      const before = term.buffer.active.viewportY
      term.scrollLines(20)
      if (term.buffer.active.viewportY === before) term.scrollLines(-20)
    })
    await expect(list).toBeHidden()
    await page.evaluate(() => {
      const term = (window as unknown as { __term?: { scrollToBottom: () => void } }).__term
      term?.scrollToBottom()
    })
    await expect(list).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(list).toBeHidden()
    await enter(page)

    // 清理：片段与窗口尺寸不影响其他用例。
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1280, 800))
    await page.getByRole('button', { name: '设置' }).click()
    const cleanup = page.getByRole('dialog', { name: '设置' })
    await expect(cleanup).toBeVisible()
    const cleanupSnippets = cleanup.getByLabel('用户片段（每行一条，可作为补全候选）')
    await cleanupSnippets.fill('')
    await cleanupSnippets.blur()
    await cleanup.getByRole('button', { name: '关闭' }).click()
    await expect(cleanup).toBeHidden()
  } finally {
    await app.close()
  }
})

test('默认 WebGL 渲染下虚影与输入行对齐', async () => {
  test.setTimeout(180_000)
  // 候选来自设置里的片段，避免依赖本地 shell 的回车入库时序。
  await writeFile(
    join(userData, 'settings.json'),
    JSON.stringify({ localShell: 'cmd.exe', snippets: ['echo gl-check'] }),
    'utf8',
  )
  // 与其余用例不同：不设置 CMDPOWER_NO_WEBGL，覆盖真实默认渲染路径。
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      USERPROFILE: userData,
      HOME: userData,
    },
  })

  try {
    const page = await app.firstWindow()
    // WebGL 渲染器没有 .xterm-rows，用缓冲当前行等提示符。
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    await waitForPortCount(page, 1)
    await expect
      .poll(async () => (await currentLine(page)).trimEnd().endsWith('>'), { timeout: 20_000 })
      .toBe(true)

    await type(page, 'echo gl-')
    await expect(ghost(page)).toBeVisible({ timeout: 10_000 })
    await expect(ghost(page)).toHaveText('check')
    await expectGhostAlignedWithInputRow(page)
  } finally {
    await app.close()
  }
})
