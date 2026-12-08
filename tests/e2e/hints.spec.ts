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
})

test.afterAll(async () => {
  await server.close()
  await rm(userData, { recursive: true, force: true })
})

test('行内虚影、Tab 接受/透传、Esc 取消与历史入库', async () => {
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

    // 唯一候选：显示剩余部分的虚影。
    await type(page, 'echo on')
    await expect(ghost(page)).toBeVisible({ timeout: 10_000 })
    await expect(ghost(page)).toHaveText('e')

    // Tab 接受：补全文本发到远端，远端没有收到 Tab 字节（否则这一行会多出制表符）。
    await page.keyboard.press('Tab')
    await expect(activeRows(page)).toContainText('echo one')
    await expect(ghost(page)).toBeHidden()
    await enter(page)

    // 多候选：只计数不画虚影；Tab 交给远端。
    await type(page, 'echo only')
    await enter(page)
    await expect.poll(historyText, { timeout: 10_000 }).toContain('echo only')

    await type(page, 'echo on')
    await expect(ghost(page)).toBeHidden()
    await page.keyboard.press('Tab')
    await expect(ghost(page)).toBeHidden()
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
    const panel = page.locator('.file-pane__host:not([aria-hidden="true"])')
    await panel.getByRole('button', { name: /var\// }).click()
    await expect(panel.getByRole('button', { name: /my app\// })).toBeVisible({ timeout: 10_000 })
    await panel.getByRole('button', { name: /my app\// }).click()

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
