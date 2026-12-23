import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

const PACKAGED_EXE = resolve('release/win-unpacked/cmdpower.exe')

test.describe('打包产物冒烟', () => {
  let userData: string

  test.beforeAll(async () => {
    userData = await mkdtemp(join(tmpdir(), 'cmdpower-packaged-'))
  })

  test.afterAll(async () => {
    await rm(userData, { recursive: true, force: true })
  })

  test('win-unpacked 可启动、以 packaged 模式运行且渲染进程无 Node 能力', async () => {
    test.skip(!existsSync(PACKAGED_EXE), '未找到 release/win-unpacked，先跑 pnpm build')
    test.setTimeout(180_000)

    const app = await electron.launch({
      executablePath: PACKAGED_EXE,
      env: {
        ...process.env,
        CMDPOWER_USER_DATA: userData,
        CMDPOWER_NO_WEBGL: '1',
        // 打包冒烟也走假更新后端，绝不在测试里访问真实 GitHub Releases。
        CMDPOWER_TEST_UPDATE: '1',
        USERPROFILE: userData,
        HOME: userData,
      },
    })

    try {
      expect(await app.evaluate(({ app: electronApp }) => electronApp.isPackaged)).toBe(true)

      const page = await app.firstWindow()
      await expect(page.getByTestId('brand-lockup')).toBeVisible()
      await expect(page.getByTestId('brand-lockup')).toHaveAttribute('aria-label', 'cmdpower')
      await expect(page.getByRole('button', { name: '主机' })).toBeVisible()

      const globals = await page.evaluate(() => ({
        require: typeof (globalThis as { require?: unknown }).require,
        process: typeof (globalThis as { process?: unknown }).process,
        bridge: typeof window.cmdpower,
      }))
      expect(globals.require).toBe('undefined')
      expect(globals.process).toBe('undefined')
      expect(globals.bridge).toBe('object')

      // —— 打包产物里的本地终端：证明 asarUnpack 后的 node-pty 能加载并跑命令 ——
      await expect(page.getByRole('tab', { name: '本地终端' })).toBeVisible({ timeout: 30_000 })
      await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 30_000 })
      await page.evaluate(() => {
        const ports = (window as unknown as { __termPorts?: MessagePort[] }).__termPorts
        const port = ports?.[0]
        if (!port) throw new Error('本地终端端口尚未就绪')
        port.postMessage({ t: 'input', data: new TextEncoder().encode('echo packaged-local-marker\r').buffer })
      })
      await expect(page.locator('.terminal-layer--active .xterm-rows')).toContainText('packaged-local-marker', {
        timeout: 30_000,
      })
    } finally {
      await app.close()
    }
  })

  test('静默安装后的可执行文件可启动', async () => {
    const installedExe = process.env.CMDPOWER_INSTALLED_EXE
    test.skip(!installedExe || !existsSync(installedExe), '未设置 CMDPOWER_INSTALLED_EXE 或文件不存在')
    test.setTimeout(120_000)

    const app = await electron.launch({
      executablePath: installedExe,
      env: {
        ...process.env,
        CMDPOWER_USER_DATA: userData,
        CMDPOWER_NO_WEBGL: '1',
        CMDPOWER_TEST_UPDATE: '1',
        USERPROFILE: userData,
        HOME: userData,
      },
    })

    try {
      expect(await app.evaluate(({ app: electronApp }) => electronApp.isPackaged)).toBe(true)
      const page = await app.firstWindow()
      await expect(page.getByTestId('brand-lockup')).toBeVisible()
      await expect(page.getByTestId('brand-lockup')).toHaveAttribute('aria-label', 'cmdpower')
      await expect(page.getByRole('tab', { name: '本地终端' })).toBeVisible({ timeout: 30_000 })
    } finally {
      await app.close()
    }
  })
})
