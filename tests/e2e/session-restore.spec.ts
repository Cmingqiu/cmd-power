import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createClientKeyPair, startTestSshServer } from '../fixtures/ssh-server'

const PASSWORD = 'test-password'
const runFile = promisify(execFile)

type SavedTab = { id: string; kind: string; title: string; group: string; host?: { id: string } }
type SavedSnapshot = { tabs: SavedTab[]; activeId: string | null }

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

async function tempUserData(): Promise<string> {
  return await mkdtemp(join(tmpdir(), 'cmdpower-session-restore-'))
}

async function readSnapshot(userData: string): Promise<SavedSnapshot | null> {
  try {
    const raw = JSON.parse(await readFile(join(userData, 'sessions.json'), 'utf8')) as {
      snapshot?: SavedSnapshot | null
    }
    return raw.snapshot ?? null
  } catch {
    return null
  }
}

async function waitForSnapshot(
  userData: string,
  check: (snapshot: SavedSnapshot) => boolean,
): Promise<void> {
  await expect
    .poll(
      async () => {
        const snapshot = await readSnapshot(userData)
        return snapshot !== null && check(snapshot)
      },
      { timeout: 10_000 },
    )
    .toBe(true)
}

async function expectConnected(page: Page): Promise<void> {
  await expect(page.getByTestId('ctxbar-state')).toHaveAttribute('data-status', 'connected', { timeout: 20_000 })
}

async function tabNames(page: Page): Promise<string[]> {
  return await page
    .getByRole('tablist', { name: '会话' })
    .getByRole('tab')
    .evaluateAll((nodes) => nodes.map((node) => node.textContent?.trim() ?? ''))
}

async function waitForPortCount(page: Page, count: number): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __termPorts?: MessagePort[] }).__termPorts?.length ?? 0), {
      timeout: 20_000,
    })
    .toBeGreaterThanOrEqual(count)
}

async function sendToLatestPort(page: Page, text: string): Promise<void> {
  await page.evaluate((value) => {
    const ports = (window as unknown as { __termPorts?: MessagePort[] }).__termPorts
    const port = ports?.[ports.length - 1]
    if (!port) throw new Error('还没有可用的终端端口')
    port.postMessage({ t: 'input', data: new TextEncoder().encode(value).buffer })
  }, text)
}

function activeRows(page: Page) {
  return page.locator('.terminal-layer--active .xterm-rows')
}

async function trustHostIfAsked(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', { name: '确认服务器指纹' })
  const visible = await dialog
    .waitFor({ state: 'visible', timeout: 8_000 })
    .then(() => true)
    .catch(() => false)
  if (visible) await dialog.getByRole('button', { name: '信任并继续' }).click()
}

/** 通过主机对话框新增一台记住密码的手动主机并立即连上（首次信任主机指纹）。 */
async function addRememberedHost(page: Page, name: string, port: number): Promise<void> {
  await page.getByTestId('rail-hosts').click()
  const dialog = page.getByRole('dialog', { name: '主机管理' })
  await dialog.getByLabel('名称').fill(name)
  await dialog.getByLabel('地址').fill('127.0.0.1')
  await dialog.getByLabel('端口').fill(String(port))
  await dialog.getByLabel('用户').fill('tester')
  await dialog.getByLabel('密码', { exact: true }).fill(PASSWORD)
  await dialog.getByRole('button', { name: '添加主机' }).click()
  const hostButton = dialog.getByRole('button', { name: new RegExp(name) })
  await expect(hostButton).toBeVisible({ timeout: 10_000 })
  await hostButton.click()
  await trustHostIfAsked(page)
  await expectConnected(page)
}

/** 从「新建会话」对话框再连一台已存主机，新开一个标签。 */
async function connectSavedHost(page: Page, name: string): Promise<void> {
  await page.getByTestId('rail-new').click()
  const dialog = page.getByRole('dialog', { name: '主机管理' })
  await dialog.getByRole('button', { name: new RegExp(name) }).click()
  await expectConnected(page)
}

async function openLocalTab(page: Page): Promise<void> {
  await page.getByTestId('rail-new').click()
  const dialog = page.getByRole('dialog', { name: '主机管理' })
  await dialog.getByRole('button', { name: '本地终端' }).click()
  await expectConnected(page)
}

async function renameTab(page: Page, from: string, to: string): Promise<void> {
  await page.getByRole('tab', { name: from, exact: true }).dblclick()
  const input = page.getByLabel('会话名称')
  await input.fill(to)
  await input.press('Enter')
  await expect(page.getByTestId(`tab-${to}`)).toBeVisible()
}

async function moveTabToGroup(page: Page, title: string, group: string): Promise<void> {
  await page.getByTestId(`tab-${title}`).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '移动到分组…' }).click()
  const dialog = page.getByRole('dialog', { name: '移动到分组' })
  await dialog.getByLabel('分组').fill(group)
  await dialog.getByRole('button', { name: '移动' }).click()
  await expect(page.getByTestId(`group-${group}`)).toBeVisible()
}

async function closeQuietly(app: ElectronApplication | undefined): Promise<void> {
  if (!app) return
  await app.close().catch(() => {})
}

/** 强杀整棵进程树（含本地 shell 子进程），模拟崩溃而不是正常退出。 */
async function killTree(app: ElectronApplication): Promise<void> {
  const child = app.process()
  if (child.pid) await runFile('taskkill', ['/pid', String(child.pid), '/T', '/F']).catch(() => {})
  await new Promise<void>((resolve) => {
    if (child.exitCode !== null) {
      resolve()
      return
    }
    const timer = setTimeout(resolve, 5_000)
    timer.unref()
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

test('重启后原样恢复清单：标题、分组、顺序、当前页；只自动重连当前页，输出不恢复', async () => {
  test.setTimeout(240_000)
  const server = await startTestSshServer()
  const userData = await tempUserData()
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData)
    const page = await app.firstWindow()
    await expect(page.getByRole('tab')).toHaveCount(1, { timeout: 20_000 })
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible()
    await expectConnected(page)

    await addRememberedHost(page, '恢复主机', server.port)
    await expect(page.getByRole('tab')).toHaveCount(2)
    await connectSavedHost(page, '恢复主机')
    await expect(page.getByRole('tab')).toHaveCount(3)
    await openLocalTab(page)
    await expect(page.getByRole('tab')).toHaveCount(4)

    // 在本地终端里留下输出，用来验证重启只恢复会话、不回放屏幕。
    await waitForPortCount(page, 4)
    await sendToLatestPort(page, 'echo local-marker\r')
    await expect(activeRows(page)).toContainText('local-marker', { timeout: 15_000 })

    await renameTab(page, '恢复主机', '生产机')
    await renameTab(page, '恢复主机 (2)', '测试机')
    await renameTab(page, '本地终端 (2)', '本机终端')
    await moveTabToGroup(page, '生产机', '生产')
    await moveTabToGroup(page, '测试机', '测试')

    await page.getByRole('tab', { name: '测试机', exact: true }).click()
    await expectConnected(page)
    await waitForSnapshot(
      userData,
      (snapshot) =>
        snapshot.tabs.length === 4 &&
        snapshot.tabs.map((tab) => tab.title).join('|') === '本地终端|生产机|测试机|本机终端' &&
        snapshot.tabs.map((tab) => tab.group).join('|') === 'Local|生产|测试|Local' &&
        snapshot.tabs[0]?.kind === 'local' &&
        snapshot.tabs[0]?.host === undefined &&
        snapshot.tabs[1]?.host !== undefined &&
        snapshot.activeId === snapshot.tabs[2]?.id &&
        snapshot.tabs.every((tab) => !('status' in tab) && !('sessionId' in tab)),
    )
    const orderBefore = await tabNames(page)
    expect(orderBefore).toEqual(['本地终端', '本机终端', '生产机', '测试机'])
    const shellsBefore = server.stats().shells
    expect(shellsBefore).toBe(2)

    await app.close()
    app = undefined

    app = await launch(userData)
    const page2 = await app.firstWindow()
    await expect(page2.getByRole('tab')).toHaveCount(4, { timeout: 20_000 })
    expect(await tabNames(page2)).toEqual(orderBefore)
    await expect(page2.getByRole('tab', { name: '测试机', exact: true })).toHaveAttribute('aria-selected', 'true')

    // 只重连上次的当前页「测试机」；「生产机」停在已断开，点数只多一个 shell。
    await expectConnected(page2)
    await expect.poll(() => server.stats().shells, { timeout: 10_000 }).toBe(shellsBefore + 1)
    await expect(page2.getByTestId('tab-生产机').locator('.dot--closed')).toBeVisible()
    await page2.waitForTimeout(500)
    expect(server.stats().shells).toBe(shellsBefore + 1)

    await page2.getByRole('tab', { name: '生产机', exact: true }).click()
    await expect(page2.getByTestId('ctxbar-state')).toHaveAttribute('data-status', 'closed')
    const notice = page2.getByTestId('session-notice')
    await expect(notice).toContainText('已断开')
    expect(server.stats().shells).toBe(shellsBefore + 1)
    await notice.getByRole('button', { name: '重连' }).click()
    await expectConnected(page2)
    await expect.poll(() => server.stats().shells, { timeout: 10_000 }).toBe(shellsBefore + 2)

    // 本地标签恢复成新 shell：上次的 local-marker 输出不在了。
    await page2.getByRole('tab', { name: '本地终端', exact: true }).click()
    await expectConnected(page2)
    await expect(activeRows(page2)).toBeVisible()
    await expect(activeRows(page2)).not.toContainText('local-marker')
  } finally {
    await closeQuietly(app)
    await server.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('上次关光全部会话就退出：下次保持空工作区；首次启动仍自动开本地终端', async () => {
  test.setTimeout(180_000)
  const userData = await tempUserData()
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData)
    const page = await app.firstWindow()
    const localTab = page.getByRole('tab', { name: '本地终端', exact: true })
    await expect(localTab).toBeVisible({ timeout: 20_000 })
    await expectConnected(page)
    await waitForSnapshot(userData, (snapshot) => snapshot.tabs.length === 1 && snapshot.tabs[0]?.kind === 'local')

    await page.getByRole('button', { name: '关闭 本地终端' }).click()
    await expect(page.getByRole('tab')).toHaveCount(0)
    await expect(page.getByText('点击左侧「新建会话」选择主机')).toBeVisible()
    await waitForSnapshot(userData, (snapshot) => snapshot.tabs.length === 0 && snapshot.activeId === null)
    await app.close()
    app = undefined

    app = await launch(userData)
    const page2 = await app.firstWindow()
    await expect(page2.getByText('点击左侧「新建会话」选择主机')).toBeVisible({ timeout: 20_000 })
    await expect(page2.getByRole('tab')).toHaveCount(0)
    await page2.waitForTimeout(800)
    await expect(page2.getByRole('tab')).toHaveCount(0)
  } finally {
    await closeQuietly(app)
    await rm(userData, { recursive: true, force: true })
  }
})

test('改名后立刻退出：最后一次变更仍落盘', async () => {
  test.setTimeout(180_000)
  const userData = await tempUserData()
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData)
    const page = await app.firstWindow()
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible({ timeout: 20_000 })
    await expectConnected(page)
    await page.getByRole('tab', { name: '本地终端', exact: true }).dblclick()
    const input = page.getByLabel('会话名称')
    await input.fill('刚改的名')
    await input.press('Enter')
    await expect(page.getByTestId('tab-刚改的名')).toBeVisible()
    // 不等文件轮询，直接关闭窗口：退出前应等已发出的最后一笔写入完成。
    await app.close()
    app = undefined

    app = await launch(userData)
    const page2 = await app.firstWindow()
    await expect(page2.getByTestId('tab-刚改的名')).toBeVisible({ timeout: 20_000 })
    await expect(page2.getByRole('tab', { name: '本地终端', exact: true })).toHaveCount(0)
  } finally {
    await closeQuietly(app)
    await rm(userData, { recursive: true, force: true })
  }
})

test('ssh-config 无保存凭据的主机：重启不弹凭据框，停在已断开，点重连才要密码', async () => {
  test.setTimeout(240_000)
  const server = await startTestSshServer()
  const userData = await tempUserData()
  let app: ElectronApplication | undefined
  try {
    await mkdir(join(userData, '.ssh'), { recursive: true })
    await writeFile(
      join(userData, '.ssh', 'config'),
      ['Host box-nosecret', '  HostName 127.0.0.1', `  Port ${server.port}`, '  User tester', ''].join('\n'),
      'utf8',
    )
    app = await launch(userData)
    const page = await app.firstWindow()
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible({ timeout: 20_000 })
    await expectConnected(page)

    await page.getByTestId('rail-hosts').click()
    await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: /box-nosecret/ }).click()
    const passwordDialog = page.getByRole('dialog', { name: '输入密码' })
    await expect(passwordDialog).toBeVisible({ timeout: 10_000 })
    await passwordDialog.getByLabel('密码').fill(PASSWORD)
    await passwordDialog.getByRole('button', { name: '连接' }).click()
    await trustHostIfAsked(page)
    await expectConnected(page)
    await expect(page.getByRole('tab')).toHaveCount(2)
    await waitForSnapshot(
      userData,
      (snapshot) => snapshot.activeId !== null && snapshot.tabs.find((tab) => tab.id === snapshot.activeId)?.title === 'box-nosecret',
    )
    const shellsBefore = server.stats().shells
    expect(shellsBefore).toBe(1)

    await app.close()
    app = undefined

    app = await launch(userData)
    const page2 = await app.firstWindow()
    await expect(page2.getByRole('tab')).toHaveCount(2, { timeout: 20_000 })
    await expect(page2.getByRole('tab', { name: 'box-nosecret', exact: true })).toHaveAttribute('aria-selected', 'true')
    await expect(page2.getByTestId('ctxbar-state')).toHaveAttribute('data-status', 'closed')
    await page2.waitForTimeout(800)
    await expect(page2.getByRole('dialog')).toHaveCount(0)
    await expect(page2.getByTestId('session-notice')).toContainText('已断开')
    await expect(page2.getByTestId('session-notice')).toContainText('重连')
    expect(server.stats().shells).toBe(shellsBefore)

    // 用户主动重连才走现有凭据流程：弹密码框、登录成功。
    await page2.getByTestId('session-notice').getByRole('button', { name: '重连' }).click()
    const retryDialog = page2.getByRole('dialog', { name: '输入密码' })
    await expect(retryDialog).toBeVisible({ timeout: 10_000 })
    await retryDialog.getByLabel('密码').fill(PASSWORD)
    await retryDialog.getByRole('button', { name: '连接' }).click()
    await expectConnected(page2)
    await expect.poll(() => server.stats().shells, { timeout: 10_000 }).toBe(shellsBefore + 1)
  } finally {
    await closeQuietly(app)
    await server.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('ssh-config 私钥主机的当前页：hasStoredSecret 为 false 也自动连接', async () => {
  test.setTimeout(240_000)
  const { privateKeyPem } = createClientKeyPair()
  const server = await startTestSshServer({ clientKeyPem: privateKeyPem })
  const userData = await tempUserData()
  let app: ElectronApplication | undefined
  try {
    const sshDir = join(userData, '.ssh')
    await mkdir(sshDir, { recursive: true })
    const keyPath = join(sshDir, 'id_restore')
    await writeFile(keyPath, privateKeyPem, 'utf8')
    await writeFile(
      join(sshDir, 'config'),
      [
        'Host key-box',
        '  HostName 127.0.0.1',
        `  Port ${server.port}`,
        '  User tester',
        `  IdentityFile ${keyPath.replace(/\\/g, '/')}`,
        '',
      ].join('\n'),
      'utf8',
    )
    app = await launch(userData)
    const page = await app.firstWindow()
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible({ timeout: 20_000 })
    await expectConnected(page)

    await page.getByTestId('rail-hosts').click()
    await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: /key-box/ }).click()
    await trustHostIfAsked(page)
    await expectConnected(page)
    await expect(page.getByRole('tab')).toHaveCount(2)
    await waitForSnapshot(
      userData,
      (snapshot) => snapshot.activeId !== null && snapshot.tabs.find((tab) => tab.id === snapshot.activeId)?.title === 'key-box',
    )
    const shellsBefore = server.stats().shells
    expect(shellsBefore).toBe(1)

    await app.close()
    app = undefined

    app = await launch(userData)
    const page2 = await app.firstWindow()
    await expect(page2.getByRole('tab')).toHaveCount(2, { timeout: 20_000 })
    await expect(page2.getByRole('tab', { name: 'key-box', exact: true })).toHaveAttribute('aria-selected', 'true')
    await expectConnected(page2)
    await expect.poll(() => server.stats().shells, { timeout: 10_000 }).toBe(shellsBefore + 1)
    await expect(page2.getByRole('dialog')).toHaveCount(0)
  } finally {
    await closeQuietly(app)
    await server.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('已存凭据解不开（加密密钥变了）：启动静默退回已断开不弹框，点重连可补密码', async () => {
  test.setTimeout(240_000)
  const server = await startTestSshServer()
  const userData = await tempUserData()
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData)
    const page = await app.firstWindow()
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible({ timeout: 20_000 })
    await expectConnected(page)
    await addRememberedHost(page, '坏凭据主机', server.port)
    await expect(page.getByRole('tab')).toHaveCount(2)
    await waitForSnapshot(
      userData,
      (snapshot) => snapshot.activeId !== null && snapshot.tabs.find((tab) => tab.id === snapshot.activeId)?.title === '坏凭据主机',
    )
    const shellsBefore = server.stats().shells
    await app.close()
    app = undefined

    // 模拟密钥轮换/迁移：主机还标记着已存凭据，但密文已经解不开。
    const secretsPath = join(userData, 'secrets.json')
    const secrets = JSON.parse(await readFile(secretsPath, 'utf8')) as {
      schemaVersion: number
      secrets: Record<string, string>
    }
    for (const key of Object.keys(secrets.secrets)) secrets.secrets[key] = Buffer.alloc(24, 7).toString('base64')
    await writeFile(secretsPath, JSON.stringify(secrets), 'utf8')

    app = await launch(userData)
    const page2 = await app.firstWindow()
    await expect(page2.getByRole('tab')).toHaveCount(2, { timeout: 20_000 })
    await expect(page2.getByRole('tab', { name: '坏凭据主机', exact: true })).toHaveAttribute('aria-selected', 'true')
    // 自动尝试撞上 E_AUTH_REQUIRED：不弹框，安静地退回已断开。
    await expect(page2.getByTestId('ctxbar-state')).toHaveAttribute('data-status', 'closed', { timeout: 20_000 })
    await page2.waitForTimeout(800)
    await expect(page2.getByRole('dialog')).toHaveCount(0)
    await expect(page2.getByTestId('session-notice')).toContainText('已断开')
    expect(server.stats().shells).toBe(shellsBefore)

    await page2.getByTestId('session-notice').getByRole('button', { name: '重连' }).click()
    const passwordDialog = page2.getByRole('dialog', { name: '输入密码' })
    await expect(passwordDialog).toBeVisible({ timeout: 10_000 })
    await passwordDialog.getByLabel('密码').fill(PASSWORD)
    await passwordDialog.getByRole('button', { name: '连接' }).click()
    await expectConnected(page2)
    await expect.poll(() => server.stats().shells, { timeout: 10_000 }).toBe(shellsBefore + 1)
  } finally {
    await closeQuietly(app)
    await server.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('强杀进程后仍恢复最后清单；当前页是本地时不自动连 SSH 标签', async () => {
  test.setTimeout(240_000)
  const server = await startTestSshServer()
  const userData = await tempUserData()
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData)
    const page = await app.firstWindow()
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible({ timeout: 20_000 })
    await expectConnected(page)

    await addRememberedHost(page, '强杀主机', server.port)
    await expect(page.getByRole('tab')).toHaveCount(2)
    await renameTab(page, '强杀主机', '强杀后还在')
    await page.getByRole('tab', { name: '本地终端', exact: true }).click()
    await expectConnected(page)
    await waitForSnapshot(
      userData,
      (snapshot) =>
        snapshot.tabs.length === 2 &&
        snapshot.tabs.map((tab) => tab.title).join('|') === '本地终端|强杀后还在' &&
        snapshot.activeId === snapshot.tabs[0]?.id,
    )
    const shellsBefore = server.stats().shells
    expect(shellsBefore).toBe(1)

    await killTree(app)
    app = undefined

    app = await launch(userData)
    const page2 = await app.firstWindow()
    await expect(page2.getByRole('tab')).toHaveCount(2, { timeout: 20_000 })
    expect(await tabNames(page2)).toEqual(['本地终端', '强杀后还在'])
    await expect(page2.getByRole('tab', { name: '本地终端', exact: true })).toHaveAttribute('aria-selected', 'true')
    await expectConnected(page2)
    await expect(page2.getByTestId('tab-强杀后还在').locator('.dot--closed')).toBeVisible()
    await page2.waitForTimeout(500)
    expect(server.stats().shells).toBe(shellsBefore)

    await page2.getByRole('tab', { name: '强杀后还在', exact: true }).click()
    await expect(page2.getByTestId('ctxbar-state')).toHaveAttribute('data-status', 'closed')
    await page2.getByTestId('session-notice').getByRole('button', { name: '重连' }).click()
    // 强杀可能让 Electron 尚未落盘的 safeStorage 密钥丢失：此时凭据解不开，
    // 回到现有补凭据流程；没丢时就照常直接用已存密码连上。两条都符合设计。
    const passwordDialog = page2.getByRole('dialog', { name: '输入密码' })
    const needsPassword = await passwordDialog
      .waitFor({ state: 'visible', timeout: 3_000 })
      .then(() => true)
      .catch(() => false)
    if (needsPassword) {
      await passwordDialog.getByLabel('密码').fill(PASSWORD)
      await passwordDialog.getByRole('button', { name: '连接' }).click()
    }
    await expectConnected(page2)
    await expect.poll(() => server.stats().shells, { timeout: 10_000 }).toBe(shellsBefore + 1)
  } finally {
    await closeQuietly(app)
    await server.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})

test('主机已不在清单：保留标签并写明原因，没有重连入口；损坏快照回退为首次启动', async () => {
  test.setTimeout(180_000)
  const userData = await tempUserData()
  let app: ElectronApplication | undefined
  try {
    await writeFile(
      join(userData, 'sessions.json'),
      JSON.stringify({
        schemaVersion: 1,
        snapshot: {
          tabs: [
            {
              id: 'ghost-1',
              kind: 'ssh',
              host: {
                id: 'manual:gone',
                name: '幽灵机',
                host: '127.0.0.1',
                port: 65_000,
                username: 'tester',
                authKind: 'password',
                hasStoredSecret: false,
                source: 'manual',
              },
              title: '幽灵机',
              group: 'SSH',
            },
          ],
          activeId: 'ghost-1',
        },
      }),
      'utf8',
    )
    app = await launch(userData)
    const page = await app.firstWindow()
    await expect(page.getByRole('tab', { name: '幽灵机', exact: true })).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('ctxbar-state')).toHaveAttribute('data-status', 'failed')
    const notice = page.getByTestId('session-notice')
    await expect(notice).toContainText('连接失败')
    await expect(notice).toContainText('主机已不在主机清单中')
    await expect(notice.getByRole('button')).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)

    await page.getByRole('button', { name: '关闭 幽灵机' }).click()
    await expect(page.getByRole('tab')).toHaveCount(0)
    await expect(page.getByText('点击左侧「新建会话」选择主机')).toBeVisible()
    await app.close()
    app = undefined

    await writeFile(join(userData, 'sessions.json'), '{broken', 'utf8')
    app = await launch(userData)
    const page2 = await app.firstWindow()
    await expect(page2.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible({ timeout: 20_000 })
    await expect(page2.getByRole('tab')).toHaveCount(1)
    await expectConnected(page2)
    expect(await readFile(join(userData, 'sessions.json.corrupt'), 'utf8')).toBe('{broken')
  } finally {
    await closeQuietly(app)
    await rm(userData, { recursive: true, force: true })
  }
})

test('主机清单读取失败：不清空已有会话快照，退回快照里的主机信息恢复', async () => {
  test.setTimeout(240_000)
  const server = await startTestSshServer()
  const userData = await tempUserData()
  let app: ElectronApplication | undefined
  try {
    app = await launch(userData)
    const page = await app.firstWindow()
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible({ timeout: 20_000 })
    await expectConnected(page)
    await addRememberedHost(page, '清单失败主机', server.port)
    await expect(page.getByRole('tab')).toHaveCount(2)
    await waitForSnapshot(
      userData,
      (snapshot) =>
        snapshot.tabs.length === 2 &&
        snapshot.tabs[1]?.title === '清单失败主机' &&
        snapshot.activeId === snapshot.tabs[1]?.id,
    )
    await app.close()
    app = undefined

    // 让 hosts:list 的 IPC 失败：hosts.json 变成目录，主进程读取主机存储时会抛错。
    await rm(join(userData, 'hosts.json'))
    await mkdir(join(userData, 'hosts.json'))

    app = await launch(userData)
    const page2 = await app.firstWindow()
    await expect(page2.getByRole('tab')).toHaveCount(2, { timeout: 20_000 })
    await expect(page2.getByRole('tab', { name: '清单失败主机', exact: true })).toBeVisible()
    // 快照没有被「首次启动兜底」的单个本地终端覆盖。
    await expect
      .poll(
        async () => (await readSnapshot(userData))?.tabs.map((tab) => tab.title).join('|') ?? '',
        { timeout: 5_000 },
      )
      .toBe('本地终端|清单失败主机')
  } finally {
    await closeQuietly(app)
    await server.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})
