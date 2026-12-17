import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test'
import { startTestSshServer, type TestServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'

async function launch(userData: string, extraEnv: Record<string, string> = {}): Promise<ElectronApplication> {
  return await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      USERPROFILE: userData,
      HOME: userData,
      ...extraEnv,
    },
  })
}

async function openSettings(page: Page) {
  await page.getByRole('button', { name: '设置' }).click()
  const dialog = page.getByRole('dialog', { name: '设置' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function css(locator: Locator, property: string, pseudo?: string): Promise<string> {
  return await locator.evaluate(
    (element, options) => getComputedStyle(element, options.pseudo ?? null).getPropertyValue(options.property).trim(),
    { property, pseudo },
  )
}

type DomNode = {
  nodeId?: number
  attributes?: string[]
  children?: DomNode[]
  shadowRoots?: DomNode[]
}

/** UA 滑杆轨道只暴露在 Chromium 的伪元素节点里，getComputedStyle 拿不到；这里读它实际渲染的计算颜色。 */
async function rangeTrackBackground(page: Page): Promise<string> {
  const client = await page.context().newCDPSession(page)
  try {
    await client.send('DOM.enable')
    await client.send('CSS.enable')
    const { root } = await client.send('DOM.getDocument', { depth: -1, pierce: true })
    const findTrack = (node: DomNode | undefined): number | undefined => {
      if (!node) return undefined
      if (node.attributes?.includes('-webkit-slider-runnable-track')) return node.nodeId
      for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
        const found = findTrack(child)
        if (found !== undefined) return found
      }
      return undefined
    }
    const nodeId = findTrack(root)
    if (nodeId === undefined) throw new Error('没有找到滑杆轨道伪元素')
    const { computedStyle } = await client.send('CSS.getComputedStyleForNode', { nodeId })
    return computedStyle.find((entry) => entry.name === 'background-color')?.value ?? ''
  } finally {
    await client.detach().catch(() => {})
  }
}

type Rgba = [number, number, number, number]

function parseColor(value: string): Rgba {
  const match = /rgba?\(([^)]+)\)/i.exec(value)
  if (!match) throw new Error(`不是 rgb/rgba 颜色：${value}`)
  const channels = match[1]!.split(/[\s,/]+/).filter(Boolean).map(Number)
  return [channels[0] ?? 0, channels[1] ?? 0, channels[2] ?? 0, channels[3] ?? 1]
}

function over(foreground: Rgba, background: Rgba): Rgba {
  const alpha = foreground[3] + background[3] * (1 - foreground[3])
  if (alpha === 0) return [0, 0, 0, 0]
  return [
    (foreground[0] * foreground[3] + background[0] * background[3] * (1 - foreground[3])) / alpha,
    (foreground[1] * foreground[3] + background[1] * background[3] * (1 - foreground[3])) / alpha,
    (foreground[2] * foreground[3] + background[2] * background[3] * (1 - foreground[3])) / alpha,
    alpha,
  ]
}

function luminance(color: Rgba): number {
  const channels = color.slice(0, 3).map((channel) => {
    const normalized = channel / 255
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * (channels[0] ?? 0) + 0.7152 * (channels[1] ?? 0) + 0.0722 * (channels[2] ?? 0)
}

function contrast(foreground: Rgba, background: Rgba): number {
  const lighter = Math.max(luminance(foreground), luminance(background))
  const darker = Math.min(luminance(foreground), luminance(background))
  return (lighter + 0.05) / (darker + 0.05)
}

function expectReadable(foreground: string, background: string, minimum = 4.5): void {
  expect(
    contrast(parseColor(foreground), parseColor(background)),
    `${foreground} on ${background}`,
  ).toBeGreaterThanOrEqual(minimum)
}

async function expectLightDialog(dialog: Locator): Promise<void> {
  expect(await css(dialog, 'background-color')).toBe('rgba(28, 43, 41, 0.32)')
  expect(await css(dialog.locator('.dialog'), 'background-image')).toContain('rgb(252, 253, 252)')
  expect(await css(dialog.locator('.dialog'), 'border-top-color')).toBe('rgb(195, 208, 204)')
  expect(await css(dialog.locator('.dialog'), 'color')).toBe('rgb(28, 43, 41)')
}

test('设置弹框：外观与输入提示控件在浅色下使用浅色表面，切换时已打开的弹框即时更新并恢复深色基线', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-theme-overlays-settings-'))
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    const settings = await openSettings(page)
    await settings.getByRole('tab', { name: '外观' }).click()
    await expect(settings.getByRole('tab', { name: '外观' })).toHaveAttribute('aria-selected', 'true')
    await page.mouse.move(4, 4)

    const backdrop = page.locator('.dialog-backdrop')
    const panel = settings.locator('.dialog')
    const header = settings.locator('.dialog__header')
    const headerAction = settings.getByRole('button', { name: '已知主机' })
    const close = settings.getByRole('button', { name: '关闭' })
    const esc = settings.locator('.dialog__esc')
    const nav = settings.locator('.settings-nav')
    const selectedTab = settings.getByRole('tab', { name: '外观' })
    const themeSelect = settings.getByLabel('应用主题')
    const fontFamily = settings.getByLabel('字体族')
    const fontSize = settings.getByLabel('字号')
    await expect(settings.locator('#ui-size-range')).toBeVisible()

    const darkBefore = {
      htmlTheme: await page.locator('html').getAttribute('data-theme'),
      colorScheme: await page.locator('html').evaluate((element) => getComputedStyle(element).colorScheme),
      backdrop: await css(backdrop, 'background-color'),
      panelText: await css(panel, 'color'),
      panelBorder: await css(panel, 'border-top-color'),
      panelBackground: await css(panel, 'background-image'),
      panelShadow: await css(panel, 'box-shadow'),
      headerDivider: await css(header, 'border-bottom-color'),
      headerBackground: await css(header, 'background-image'),
      controlBorder: await css(fontSize, 'border-top-color'),
      fieldBackground: await css(fontFamily, 'background-color'),
      selectedBackground: await css(selectedTab, 'background-color'),
      selectedInk: await css(selectedTab, 'color'),
      buttonBorder: await css(headerAction, 'border-top-color'),
    }
    expect(darkBefore).toMatchObject({
      htmlTheme: 'dark',
      colorScheme: 'dark',
      backdrop: 'rgba(4, 8, 12, 0.66)',
      panelText: 'rgb(228, 236, 242)',
      panelBorder: 'rgba(255, 255, 255, 0.1)',
      controlBorder: 'rgb(36, 40, 47)',
      fieldBackground: 'rgb(15, 18, 24)',
      headerDivider: 'rgba(255, 255, 255, 0.055)',
      selectedInk: 'rgb(234, 250, 244)',
    })

    // 在设置弹框仍然打开时由深色切到浅色，根主题、面板、控件一起即时更新。
    await themeSelect.selectOption('light')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect.poll(async () => css(panel, 'border-top-color')).toBe('rgb(195, 208, 204)')
    expect(await page.locator('html').evaluate((element) => getComputedStyle(element).colorScheme)).toBe('light')
    expect(await themeSelect.evaluate((element) => getComputedStyle(element).colorScheme)).toBe('light')
    await expect(settings).toBeVisible()
    await expect(themeSelect).toHaveValue('light')
    await expect(selectedTab).toHaveAttribute('aria-selected', 'true')
    // 主题切换会触发弹框内输入/按钮的 0.14s 颜色过渡；等过渡结束再采样浅色计算值。
    await panel.evaluate(async (element) => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      await Promise.all(
        element.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => undefined)),
      )
    })

    expect(await css(backdrop, 'background-color')).toBe('rgba(28, 43, 41, 0.32)')
    expect(await css(panel, 'color')).toBe('rgb(28, 43, 41)')
    expect(await css(panel, 'border-top-color')).toBe('rgb(195, 208, 204)')
    expect(await css(panel, 'background-image')).toContain('rgb(252, 253, 252)')
    expect(await css(panel, 'background-image')).toContain('rgb(243, 247, 245)')
    expect(await css(panel, 'box-shadow')).toContain('rgba(28, 43, 41, 0.22)')
    expect(await css(panel, 'box-shadow')).toContain('rgba(255, 255, 255, 0.72)')
    expect(await css(panel, 'box-shadow')).not.toContain('rgba(0, 0, 0, 0.85)')
    expect(await css(header, 'border-bottom-color')).toBe('rgb(215, 225, 222)')
    expect(await css(header, 'background-image')).toContain('rgba(28, 43, 41, 0.04)')

    expect(await css(headerAction, 'border-top-color')).toBe('rgb(120, 140, 136)')
    expect(await css(headerAction, 'background-color')).toBe('rgba(28, 43, 41, 0.04)')
    expect(await css(headerAction, 'color')).toBe('rgb(53, 71, 68)')
    expect(await css(close, 'color')).toBe('rgb(91, 110, 106)')
    await close.hover()
    await expect.poll(async () => css(close, 'background-color')).toBe('rgb(168, 66, 55)')
    expect(await css(close, 'color')).toBe('rgb(255, 255, 255)')
    await page.mouse.move(4, 4)
    expect(await css(esc, 'color')).toBe('rgb(77, 96, 93)')
    expect(await css(esc, 'border-top-color')).toBe('rgb(195, 208, 204)')
    expect(await css(esc, 'background-color')).toBe('rgba(28, 43, 41, 0.04)')
    expect(await css(esc, 'box-shadow')).toContain('rgba(28, 43, 41, 0.1)')

    expect(await css(nav, 'background-color')).toBe('rgb(241, 245, 243)')
    expect(await css(nav, 'border-right-color')).toBe('rgb(215, 225, 222)')
    expect(await css(selectedTab, 'background-color')).toBe('rgba(20, 115, 95, 0.1)')
    expect(await css(selectedTab, 'color')).toBe('rgb(14, 101, 84)')
    expect(await css(selectedTab, 'box-shadow')).toContain('rgba(20, 115, 95, 0.32)')

    for (const control of [fontFamily, fontSize, themeSelect]) {
      expect(await css(control, 'background-color')).toBe('rgb(252, 253, 252)')
      expect(await css(control, 'border-top-color')).toBe('rgb(120, 140, 136)')
      expect(await css(control, 'color')).toBe('rgb(28, 43, 41)')
    }
    await fontSize.focus()
    await expect.poll(async () => css(fontSize, 'border-top-color')).toBe('rgb(20, 115, 95)')
    expect(await css(fontSize, 'box-shadow')).toContain('rgba(20, 115, 95, 0.18)')
    expectReadable(await css(panel, 'color'), await css(fontFamily, 'background-color'))

    expect(await rangeTrackBackground(page)).toBe('rgb(120, 140, 136)')

    await settings.getByRole('tab', { name: '本地终端' }).click()
    const localShell = settings.getByLabel('本地 shell 路径')
    expect(await css(localShell, 'color', '::placeholder')).toBe('rgb(91, 110, 106)')

    await settings.getByRole('tab', { name: '输入提示' }).click()
    const snippets = settings.getByLabel('用户片段（每行一条，可作为补全候选）')
    const checkbox = settings.getByLabel('启用输入提示')
    const clear = settings.getByRole('button', { name: '清空全部历史' })
    expect(await css(snippets, 'background-color')).toBe('rgb(252, 253, 252)')
    expect(await css(snippets, 'border-top-color')).toBe('rgb(120, 140, 136)')
    expect(await css(snippets, 'color')).toBe('rgb(28, 43, 41)')
    expect(await css(checkbox, 'accent-color')).toBe('rgb(20, 115, 95)')
    expect(await css(clear, 'border-top-color')).toBe('rgb(120, 140, 136)')
    expect(await css(clear, 'background-image')).toContain('rgba(28, 43, 41, 0.08)')
    expect(await css(clear, 'color')).toBe('rgb(53, 71, 68)')
    await clear.hover()
    await expect.poll(async () => css(clear, 'background-color')).toBe('rgba(20, 115, 95, 0.1)')
    await clear.evaluate((element) => element.setAttribute('data-test-disabled', 'true'))
    await clear.evaluate((element) => ((element as HTMLButtonElement).disabled = true))
    expect(await css(clear, 'opacity')).toBe('0.55')
    await clear.evaluate((element) => ((element as HTMLButtonElement).disabled = false))

    // 切回深色立即恢复原基线，不需要关闭或重新打开设置。
    await settings.getByRole('tab', { name: '外观' }).click()
    await expect(settings.getByRole('tab', { name: '外观' })).toHaveAttribute('aria-selected', 'true')
    await page.mouse.move(4, 4)
    await themeSelect.selectOption('dark')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect.poll(async () => css(panel, 'border-top-color')).toBe('rgba(255, 255, 255, 0.1)')
    expect(await settings).toBeVisible()
    // 控件颜色带 0.14s 过渡，切回深色后立即采样会读到中间色；轮询到计算值落定再对基线。
    await expect
      .poll(
        async () => ({
          htmlTheme: await page.locator('html').getAttribute('data-theme'),
          colorScheme: await page.locator('html').evaluate((element) => getComputedStyle(element).colorScheme),
          backdrop: await css(backdrop, 'background-color'),
          panelText: await css(panel, 'color'),
          panelBorder: await css(panel, 'border-top-color'),
          panelBackground: await css(panel, 'background-image'),
          panelShadow: await css(panel, 'box-shadow'),
          headerDivider: await css(header, 'border-bottom-color'),
          headerBackground: await css(header, 'background-image'),
          controlBorder: await css(fontSize, 'border-top-color'),
          fieldBackground: await css(fontFamily, 'background-color'),
          selectedBackground: await css(selectedTab, 'background-color'),
          selectedInk: await css(selectedTab, 'color'),
          buttonBorder: await css(headerAction, 'border-top-color'),
        }),
        { timeout: 5_000 },
      )
      .toEqual(darkBefore)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('浅色下主机、密码、服务器指纹、已知主机与嵌套确认、同名冲突均使用浅色表面并可读', async () => {
  test.setTimeout(240_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-theme-overlays-dialogs-'))
  const uploadSource = join(userData, 'incoming.txt')
  await writeFile(uploadSource, 'uploaded-by-light-theme', 'utf8')
  let server: TestServer | undefined
  let app: ElectronApplication | undefined
  try {
    server = await startTestSshServer({ sftp: new VirtualFs({ '/etc': 'dir', '/etc/existing.txt': 'seed' }) })
    await mkdir(join(userData, '.ssh'), { recursive: true })
    await writeFile(
      join(userData, '.ssh', 'config'),
      ['Host imported-box', '  HostName 127.0.0.1', `  Port ${server.port}`, '  User tester', ''].join('\n'),
      'utf8',
    )
    await writeFile(join(userData, 'settings.json'), JSON.stringify({ theme: 'light' }), 'utf8')
    app = await launch(userData, { CMDPOWER_TEST_UPLOAD_PATH: uploadSource })
    const page = await app.firstWindow()
    await expect(page.getByTestId('rail')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

    // —— 主机弹框：表面、列表、输入、下拉、复选框、错误与禁用态 ——
    await page.getByRole('button', { name: '主机' }).click()
    const hosts = page.getByRole('dialog', { name: '主机管理' })
    await expect(hosts).toBeVisible()
    const hostsPanel = hosts.locator('.dialog')
    expect(await css(hosts, 'background-color')).toBe('rgba(28, 43, 41, 0.32)')
    expect(await css(hostsPanel, 'color')).toBe('rgb(28, 43, 41)')
    expect(await css(hostsPanel, 'background-image')).toContain('rgb(252, 253, 252)')
    expect(await css(hostsPanel, 'border-top-color')).toBe('rgb(195, 208, 204)')
    const hostList = hosts.locator('.host-list')
    expect(await css(hostList, 'background-color')).toBe('rgb(241, 245, 243)')
    expect(await css(hostList, 'border-top-color')).toBe('rgb(195, 208, 204)')
    const groupInput = hosts.getByLabel('分组')
    expect(await css(groupInput, 'background-color')).toBe('rgb(252, 253, 252)')
    expect(await css(groupInput, 'border-top-color')).toBe('rgb(120, 140, 136)')
    const auth = hosts.getByLabel('认证')
    expect(await css(auth, 'background-color')).toBe('rgb(252, 253, 252)')
    expect(await css(auth, 'border-top-color')).toBe('rgb(120, 140, 136)')
    expect(await css(hosts.getByLabel('记住凭据（系统密钥库）'), 'accent-color')).toBe('rgb(20, 115, 95)')
    const importedHost = hosts.getByRole('button', { name: /imported-box/ })
    expect(await css(importedHost, 'color')).toBe('rgb(28, 43, 41)')
    expect(await css(importedHost.locator('span'), 'color')).toBe('rgb(77, 96, 93)')
    expect(await css(importedHost, 'background-color')).toBe('rgba(0, 0, 0, 0)')
    await importedHost.hover()
    await expect.poll(async () => css(importedHost, 'background-color')).toBe('rgba(20, 115, 95, 0.1)')
    await page.mouse.move(4, 4)

    const addButton = hosts.getByRole('button', { name: '添加主机' })
    expect(await css(addButton, 'border-top-color')).toBe('rgb(120, 140, 136)')
    expect(await css(addButton, 'background-image')).toContain('rgba(28, 43, 41, 0.08)')
    await addButton.click()
    const alert = hosts.getByRole('alert')
    await expect(alert).toBeVisible()
    expect(await css(alert, 'color')).toBe('rgb(168, 66, 55)')
    expect(await css(alert, 'background-color')).toBe('rgba(168, 66, 55, 0.09)')
    expect(await css(alert, 'border-top-color')).toBe('rgba(168, 66, 55, 0.35)')
    const alertBackground = over(parseColor(await css(alert, 'background-color')), parseColor('rgb(252, 253, 252)'))
    expect(contrast(parseColor(await css(alert, 'color')), alertBackground)).toBeGreaterThanOrEqual(4.5)
    await addButton.evaluate((element) => ((element as HTMLButtonElement).disabled = true))
    expect(await css(addButton, 'opacity')).toBe('0.55')
    await addButton.evaluate((element) => ((element as HTMLButtonElement).disabled = false))

    // —— 密码弹框：固定页脚、主按钮与普通按钮 ——
    await importedHost.click()
    const passwordDialog = page.getByRole('dialog', { name: '输入密码' })
    await expect(passwordDialog).toBeVisible({ timeout: 10_000 })
    expect(await css(passwordDialog.locator('.dialog'), 'background-image')).toContain('rgb(252, 253, 252)')
    expect(await css(passwordDialog.locator('p').first(), 'color')).toBe('rgb(53, 71, 68)')
    expect(await css(passwordDialog.locator('strong'), 'color')).toBe('rgb(28, 43, 41)')
    const passwordInput = passwordDialog.getByLabel('密码')
    expect(await css(passwordInput, 'background-color')).toBe('rgb(252, 253, 252)')
    await expect(passwordInput).toBeFocused()
    await expect.poll(async () => css(passwordInput, 'border-top-color')).toBe('rgb(20, 115, 95)')
    expect(await css(passwordInput, 'box-shadow')).toContain('rgba(20, 115, 95, 0.18)')
    const footer = passwordDialog.locator('.dialog__footer')
    expect(await css(footer, 'background-color')).toBe('rgb(241, 245, 243)')
    expect(await css(footer, 'border-top-color')).toBe('rgb(215, 225, 222)')
    const cancelButton = passwordDialog.getByRole('button', { name: '取消' })
    expect(await css(cancelButton, 'border-top-color')).toBe('rgb(120, 140, 136)')
    expect(await css(cancelButton, 'background-image')).toContain('rgba(28, 43, 41, 0.08)')
    const connectButton = passwordDialog.getByRole('button', { name: '连接' })
    expect(await css(connectButton, 'color')).toBe('rgb(255, 255, 255)')
    expect(await css(connectButton, 'background-image')).toContain('rgb(26, 129, 107)')
    expect(await css(connectButton, 'background-image')).toContain('rgb(20, 115, 95)')
    expect(await css(connectButton, 'border-top-color')).toBe('rgba(20, 115, 95, 0.8)')
    await connectButton.hover()
    await expect.poll(async () => css(connectButton, 'background-image')).toContain('rgb(30, 139, 116)')
    await expect.poll(async () => css(connectButton, 'border-top-color')).toBe('rgb(14, 101, 84)')
    await page.mouse.move(4, 4)
    expectReadable('rgb(255, 255, 255)', 'rgb(20, 115, 95)')
    await passwordInput.fill('test-password')
    await connectButton.click()

    // —— 服务器指纹确认：指纹框、代码、说明、主按钮 ——
    const hostKey = page.getByRole('dialog', { name: '确认服务器指纹' })
    await expect(hostKey).toBeVisible({ timeout: 15_000 })
    const fingerprint = hostKey.locator('.fingerprint')
    expect(await css(fingerprint, 'background-color')).toBe('rgb(241, 245, 243)')
    expect(await css(fingerprint, 'border-top-color')).toBe('rgb(195, 208, 204)')
    expect(await css(fingerprint, 'color')).toBe('rgb(53, 71, 68)')
    expectReadable(await css(fingerprint, 'color'), await css(fingerprint, 'background-color'))
    expect(await css(hostKey.locator('.dialog__hint'), 'color')).toBe('rgb(53, 71, 68)')
    expect(await css(hostKey.locator('code'), 'color')).toBe('rgb(14, 101, 84)')
    expectReadable(await css(hostKey.locator('code'), 'color'), 'rgb(252, 253, 252)')
    const trust = hostKey.getByRole('button', { name: '信任并继续' })
    expect(await css(trust, 'color')).toBe('rgb(255, 255, 255)')
    expect(await css(trust, 'background-image')).toContain('rgb(26, 129, 107)')
    await trust.click()
    await expect(page.locator('.terminal-layer--active .xterm-rows')).toContainText('$', { timeout: 20_000 })
    await expect(page.getByRole('tab')).toHaveCount(2)

    // —— 已知主机与嵌套确认：层级递增，Esc 只关最上层 ——
    await page.getByRole('button', { name: '主机' }).click()
    await page.getByRole('dialog', { name: '主机管理' }).getByRole('button', { name: '已知主机' }).click()
    const known = page.getByRole('dialog', { name: '已知主机' })
    await expect(known.getByText('[127.0.0.1]:')).toBeVisible()
    const removeKnown = known.locator('.host-list__remove')
    await removeKnown.hover()
    await expect.poll(async () => css(removeKnown, 'color')).toBe('rgb(168, 66, 55)')
    expect(await css(removeKnown, 'background-color')).toBe('rgba(168, 66, 55, 0.09)')
    expect(await css(removeKnown, 'border-left-color')).toBe('rgba(168, 66, 55, 0.35)')
    await page.mouse.move(4, 4)
    await removeKnown.click()
    const nestedConfirm = page.getByRole('dialog', { name: '删除已知主机' })
    await expect(nestedConfirm).toBeVisible()
    await expect.poll(() => page.locator('.dialog-backdrop').evaluateAll((elements) => elements.map((element) => getComputedStyle(element).zIndex))).toEqual(['100', '101'])
    const nestedPanel = nestedConfirm.locator('.dialog')
    expect(await css(nestedPanel, 'background-image')).toContain('rgb(252, 253, 252)')
    expect(await css(nestedPanel, 'border-top-color')).toBe('rgb(195, 208, 204)')
    expect(await css(nestedConfirm.locator('p').first(), 'color')).toBe('rgb(53, 71, 68)')
    expect(await css(nestedConfirm.locator('.dialog__footer'), 'background-color')).toBe('rgb(241, 245, 243)')
    expect(await css(nestedConfirm.getByRole('button', { name: '删除' }), 'color')).toBe('rgb(255, 255, 255)')
    await page.keyboard.press('Escape')
    await expect(nestedConfirm).toHaveCount(0)
    await expect(known).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(known).toHaveCount(0)

    // —— 同名文件冲突：浅色面板、说明与普通/主按钮 ——
    const activePanel = page.locator('[data-testid="files-pane"][aria-hidden="false"]')
    await expect(activePanel.getByTestId('tree-row-/etc')).toBeVisible({ timeout: 15_000 })
    await activePanel.getByTestId('tree-row-/etc').click()
    await expect(activePanel.getByTestId('tree-row-/etc/existing.txt')).toBeVisible({ timeout: 10_000 })
    await activePanel.getByTestId('tree-row-/etc').click({ button: 'right' })
    await page.getByTestId('menu-upload').click()
    await expect(activePanel.getByTestId('tree-row-/etc/incoming.txt')).toBeVisible({ timeout: 10_000 })
    await page.getByTestId('files-status-upload').click()
    const conflict = page.getByRole('dialog', { name: '同名文件', exact: true })
    await expect(conflict).toBeVisible({ timeout: 10_000 })
    expect(await css(conflict.locator('.dialog'), 'background-image')).toContain('rgb(252, 253, 252)')
    expect(await css(conflict.locator('.dialog__hint'), 'color')).toBe('rgb(53, 71, 68)')
    const skip = conflict.getByRole('button', { name: '跳过' })
    expect(await css(skip, 'border-top-color')).toBe('rgb(120, 140, 136)')
    expect(await css(skip, 'background-image')).toContain('rgba(28, 43, 41, 0.08)')
    const overwrite = conflict.getByRole('button', { name: '覆盖' })
    expect(await css(overwrite, 'color')).toBe('rgb(255, 255, 255)')
    expect(await css(overwrite, 'background-image')).toContain('rgb(26, 129, 107)')
    await page.keyboard.press('Escape')
    await expect(conflict).toHaveCount(0)
  } finally {
    await app?.close().catch(() => {})
    await server?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('右键菜单与通用输入、确认弹框：深色基线保留，浅色下菜单、新建文件、重命名、移动分组与删除确认协调可读', async () => {
  test.setTimeout(240_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-theme-overlays-local-'))
  const projectDir = join(userData, 'project-alpha')
  await mkdir(join(projectDir, 'src'), { recursive: true })
  await writeFile(join(projectDir, 'readme.md'), '# alpha\n', 'utf8')
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ localShell: 'cmd.exe' }), 'utf8')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    const activePanel = page.locator('[data-testid="files-pane"][aria-hidden="false"]')
    await expect(activePanel.getByTestId(`tree-row-${projectDir}`)).toBeVisible({ timeout: 20_000 })

    const tab = page.getByTestId('tab-本地终端')
    const menu = page.getByRole('menu')
    await tab.click({ button: 'right' })
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('menuitem')).toHaveText(['重命名', '移动到分组…', '关闭'])

    // 深色基线：浮层仍是原来的暗色渐变、重阴影与半透明青绿高亮。
    expect(await css(menu, 'background-image')).toContain('rgba(22, 28, 35, 0.96)')
    expect(await css(menu, 'background-image')).toContain('rgba(15, 20, 26, 0.96)')
    expect(await css(menu, 'box-shadow')).toContain('rgba(0, 0, 0, 0.85)')
    const darkSelected = menu.getByRole('menuitem').first()
    await expect(darkSelected).toBeFocused()
    await expect.poll(async () => css(darkSelected, 'background-color')).toBe('rgba(63, 191, 154, 0.12)')
    await expect.poll(async () => css(darkSelected, 'color')).toBe('rgb(234, 250, 244)')
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)

    // 从设置切到浅色后，菜单与文件操作弹框使用浅色浮层语言。
    await page.getByRole('button', { name: '设置' }).click()
    const settings = page.getByRole('dialog', { name: '设置' })
    await expect(settings).toBeVisible()
    await settings.getByRole('tab', { name: '外观' }).click()
    await settings.getByLabel('应用主题').selectOption('light')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await settings.getByRole('button', { name: '关闭' }).click()
    await expect(settings).toHaveCount(0)

    await tab.click({ button: 'right' })
    await expect(menu).toBeVisible()
    expect(await css(menu, 'background-image')).toContain('rgb(252, 253, 252)')
    expect(await css(menu, 'background-image')).toContain('rgb(243, 247, 245)')
    expect(await css(menu, 'box-shadow')).toContain('rgba(28, 43, 41, 0.22)')
    expect(await css(menu, 'box-shadow')).toContain('rgb(195, 208, 204)')
    expect(await css(menu, 'box-shadow')).not.toContain('rgba(0, 0, 0, 0.85)')
    const selectedItem = menu.getByRole('menuitem').first()
    await expect(selectedItem).toBeFocused()
    await expect.poll(async () => css(selectedItem, 'background-color')).toBe('rgba(20, 115, 95, 0.1)')
    await expect.poll(async () => css(selectedItem, 'color')).toBe('rgb(14, 101, 84)')
    const selectedBackground = over(parseColor(await css(selectedItem, 'background-color')), parseColor('rgb(252, 253, 252)'))
    expect(contrast(parseColor(await css(selectedItem, 'color')), selectedBackground)).toBeGreaterThanOrEqual(4.5)
    const normalItem = menu.getByRole('menuitem').nth(1)
    expect(await css(normalItem, 'color')).toBe('rgb(53, 71, 68)')
    expectReadable(await css(normalItem, 'color'), 'rgb(252, 253, 252)')
    await normalItem.hover()
    await expect.poll(async () => css(normalItem, 'background-color')).toBe('rgba(20, 115, 95, 0.1)')

    await normalItem.click()
    const moveDialog = page.getByRole('dialog', { name: '移动到分组' })
    await expect(moveDialog).toBeVisible()
    await expectLightDialog(moveDialog)
    expect(await css(moveDialog.getByLabel('分组'), 'background-color')).toBe('rgb(252, 253, 252)')
    expect(await css(moveDialog.getByRole('button', { name: '移动' }), 'color')).toBe('rgb(255, 255, 255)')
    await page.keyboard.press('Escape')
    await expect(moveDialog).toHaveCount(0)
    await expect(page.getByTestId('group-Local')).toContainText('1')

    // —— 本地文件：新建文件、重命名、删除确认 ——
    await activePanel.getByTestId(`tree-row-${projectDir}`).click()
    await expect(activePanel.getByTestId(`tree-row-${join(projectDir, 'src')}`)).toBeVisible()
    await page.getByTestId('files-new-file').click()
    const newFileDialog = page.getByRole('dialog', { name: '新建文件' })
    await expect(newFileDialog).toBeVisible()
    await expectLightDialog(newFileDialog)
    const fileName = newFileDialog.getByLabel('文件名')
    expect(await css(fileName, 'background-color')).toBe('rgb(252, 253, 252)')
    await expect(fileName).toBeFocused()
    await expect.poll(async () => css(fileName, 'border-top-color')).toBe('rgb(20, 115, 95)')
    const createButton = newFileDialog.getByRole('button', { name: '创建' })
    expect(await css(createButton, 'background-image')).toContain('rgb(26, 129, 107)')
    await createButton.focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+Tab')
    await expect(createButton).toBeFocused()
    expect(await css(createButton, 'outline-style')).toBe('solid')
    expect(await css(createButton, 'outline-color')).toBe('rgb(20, 115, 95)')
    await fileName.fill('created-light.txt')
    await createButton.click()
    await expect(newFileDialog).toHaveCount(0)
    const createdRow = activePanel.getByTestId(`tree-row-${join(projectDir, 'created-light.txt')}`)
    await expect(createdRow).toBeVisible({ timeout: 10_000 })

    await createdRow.click({ button: 'right' })
    await expect(menu).toBeVisible()
    expect(await css(menu, 'background-image')).toContain('rgb(252, 253, 252)')
    await page.getByTestId('menu-rename').click()
    const renameDialog = page.getByRole('dialog', { name: '重命名' })
    await expect(renameDialog).toBeVisible()
    await expectLightDialog(renameDialog)
    const newName = renameDialog.getByLabel('新名称')
    expect(await css(newName, 'background-color')).toBe('rgb(252, 253, 252)')
    await newName.fill('renamed-light.txt')
    const saveButton = renameDialog.getByRole('button', { name: '保存' })
    expect(await css(saveButton, 'color')).toBe('rgb(255, 255, 255)')
    await saveButton.click()
    await expect(renameDialog).toHaveCount(0)
    const renamedRow = activePanel.getByTestId(`tree-row-${join(projectDir, 'renamed-light.txt')}`)
    await expect(renamedRow).toBeVisible({ timeout: 10_000 })

    await renamedRow.click({ button: 'right' })
    await page.getByTestId('menu-delete').click()
    const removeDialog = page.getByRole('dialog', { name: '删除远端文件' })
    await expect(removeDialog).toBeVisible()
    await expectLightDialog(removeDialog)
    expect(await css(removeDialog.locator('p').first(), 'color')).toBe('rgb(53, 71, 68)')
    expect(await css(removeDialog.getByRole('button', { name: '删除' }), 'color')).toBe('rgb(255, 255, 255)')
    expect(await css(removeDialog.getByRole('button', { name: '删除' }), 'background-image')).toContain('rgb(26, 129, 107)')
    await removeDialog.getByRole('button', { name: '取消' }).click()
    await expect(removeDialog).toHaveCount(0)
    await expect(renamedRow).toBeVisible()
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('补全浮层：深色基线保留，设置中切到浅色时已打开浮层即时变浅，匹配、选中与说明文字可读', async () => {
  test.setTimeout(240_000)
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-theme-overlays-completion-'))
  await writeFile(
    join(userData, 'settings.json'),
    JSON.stringify({ localShell: 'cmd.exe', snippets: ['oc-one', 'oc-two', 'oc-three', 'unique-hint'] }),
    'utf8',
  )
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    const rows = page.locator('.terminal-layer--active .xterm-rows')
    await expect(rows).toContainText('>', { timeout: 20_000 })
    await page.locator('.terminal-layer--active .xterm-helper-textarea').focus()
    await page.keyboard.type('cls')
    await page.keyboard.press('Enter')
    await expect(rows).toContainText('>', { timeout: 10_000 })
    await expect(rows).not.toContainText('cls')
    await page.waitForTimeout(300)
    await page.locator('.terminal-layer--active .xterm-helper-textarea').focus()
    await page.keyboard.type('oc')
    const popover = page.locator('[data-testid="completion-popover"]')
    await expect(popover).toBeVisible({ timeout: 10_000 })
    const firstRow = popover.locator('.completion-popover__row').first()
    await expect(firstRow).toHaveClass(/is-selected/)
    const secondRow = popover.locator('.completion-popover__row').nth(1)
    const match = popover.locator('.completion-popover__match').first()
    const source = popover.locator('.completion-popover__source').first()
    const foot = popover.locator('.completion-popover__foot')
    const kbd = popover.locator('.completion-popover__kbd').first()

    // 深色基线：原暗色渐变、深阴影、亮青绿强调与选中文字。
    expect(await css(popover, 'background-image')).toContain('rgba(22, 28, 35, 0.96)')
    expect(await css(popover, 'background-image')).toContain('rgba(15, 20, 26, 0.96)')
    expect(await css(popover, 'box-shadow')).toContain('rgba(0, 0, 0, 0.85)')
    expect(await css(popover, 'color')).toBe('rgb(185, 197, 209)')
    expect(await css(secondRow, 'color')).toBe('rgb(185, 197, 209)')
    expect(await css(firstRow, 'background-color')).toBe('rgba(63, 191, 154, 0.12)')
    expect(await css(firstRow, 'color')).toBe('rgb(234, 250, 244)')
    expect(await css(match, 'color')).toBe('rgb(114, 216, 188)')
    expect(await css(source, 'color')).toBe('rgb(106, 119, 132)')

    // 不关闭已经打开的补全浮层，从设置里切主题，浮层本身也立即跟随根令牌。
    await page.getByRole('button', { name: '设置' }).click()
    const settings = page.getByRole('dialog', { name: '设置' })
    await expect(settings).toBeVisible()
    await expect(popover).toHaveCount(1)
    await settings.getByRole('tab', { name: '外观' }).click()
    await settings.getByLabel('应用主题').selectOption('light')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect.poll(async () => css(popover, 'background-image')).toContain('rgb(252, 253, 252)')
    expect(await css(firstRow, 'color')).toBe('rgb(14, 101, 84)')
    await settings.getByRole('button', { name: '关闭' }).click()
    await expect(settings).toHaveCount(0)
    await expect(popover).toBeVisible()

    expect(await css(popover, 'background-image')).toContain('rgb(252, 253, 252)')
    expect(await css(popover, 'background-image')).toContain('rgb(243, 247, 245)')
    expect(await css(popover, 'box-shadow')).toContain('rgba(28, 43, 41, 0.22)')
    expect(await css(popover, 'box-shadow')).toContain('rgb(195, 208, 204)')
    expect(await css(popover, 'box-shadow')).not.toContain('rgba(0, 0, 0, 0.85)')
    expect(await css(popover, 'color')).toBe('rgb(53, 71, 68)')
    expect(await css(secondRow, 'color')).toBe('rgb(53, 71, 68)')
    expectReadable(await css(secondRow, 'color'), 'rgb(252, 253, 252)')
    expect(await css(firstRow, 'background-color')).toBe('rgba(20, 115, 95, 0.1)')
    expect(await css(firstRow, 'color')).toBe('rgb(14, 101, 84)')
    expect(await css(firstRow, 'box-shadow')).toContain('rgba(20, 115, 95, 0.32)')
    // 选中行可能落在浮层渐变最暗的一端：用最不利的背景色核对文字对比度。
    const selectedBackground = over(parseColor(await css(firstRow, 'background-color')), parseColor('rgb(243, 247, 245)'))
    expect(contrast(parseColor(await css(firstRow, 'color')), selectedBackground)).toBeGreaterThanOrEqual(4.5)
    expect(await css(match, 'color')).toBe('rgb(14, 101, 84)')
    expect(contrast(parseColor(await css(match, 'color')), selectedBackground)).toBeGreaterThanOrEqual(4.5)
    expect(await css(source, 'color')).toBe('rgb(77, 96, 93)')
    expect(contrast(parseColor(await css(source, 'color')), selectedBackground)).toBeGreaterThanOrEqual(4.5)

    expect(await css(foot, 'border-top-color')).toBe('rgb(215, 225, 222)')
    expect(await css(foot, 'color')).toBe('rgb(91, 110, 106)')
    expectReadable(await css(foot, 'color'), 'rgb(252, 253, 252)')
    expect(await css(kbd, 'color')).toBe('rgb(91, 110, 106)')
    expect(await css(kbd, 'background-color')).toBe('rgba(28, 43, 41, 0.06)')
    expect(await css(kbd, 'box-shadow')).toContain('rgb(215, 225, 222)')
    const kbdBackground = over(parseColor(await css(kbd, 'background-color')), parseColor('rgb(252, 253, 252)'))
    expect(contrast(parseColor(await css(kbd, 'color')), kbdBackground)).toBeGreaterThanOrEqual(4.5)

    await secondRow.hover()
    await expect.poll(async () => css(secondRow, 'background-color')).toBe('rgba(28, 43, 41, 0.04)')
    expect(await css(secondRow, 'color')).toBe('rgb(53, 71, 68)')
    await page.locator('.terminal-layer--active .xterm-helper-textarea').focus()
    await page.keyboard.press('Escape')
    await expect(popover).toHaveCount(0)

    // 输入行虚影也属于补全反馈：浅色下继承弱化墨色而不是终端 ANSI 颜色。
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    await page.waitForTimeout(200)
    await page.keyboard.type('uni')
    const ghost = page.locator('.terminal-layer--active .hint-ghost')
    await expect(ghost).toBeVisible({ timeout: 10_000 })
    await expect(ghost).toHaveText('que-hint')
    expect(await css(ghost, 'color')).toBe('rgb(77, 96, 93)')
    // 浅色下虚影不再额外压透明度：深墨色直接落在画布上，实际渲染达到 4.5:1。
    expect(await css(ghost, 'opacity')).toBe('1')
    expectReadable(await css(ghost, 'color'), 'rgb(247, 248, 250)')
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
  }
})
