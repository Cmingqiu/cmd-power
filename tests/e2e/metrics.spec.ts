import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { MetricKind, MetricLevel, MetricSource, SystemMetrics } from '../../src/shared/metrics'
import { startTestSshServer, type TestServer } from '../fixtures/ssh-server'
import { VirtualFs } from '../fixtures/virtual-fs'

/**
 * 每个 e2e spec 自带内联启动器（R11）。默认带 CMDPOWER_TEST_METRICS=1 让主进程跳过自动采样，
 * 用例用 metrics:update 注入假指标，避免真实采样把断言值覆盖掉；
 * 真实 RTT 用例显式关掉它，走真实采样器 + SSH exec。
 */
async function launch(userData: string, options: { testMetrics?: boolean } = {}): Promise<ElectronApplication> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  env.CMDPOWER_USER_DATA = userData
  env.CMDPOWER_NO_WEBGL = '1'
  env.USERPROFILE = userData
  env.HOME = userData
  // 默认真实采样关闭（注入假事件）；显式 false 时连继承来的变量也清掉，走真实采样器。
  if (options.testMetrics === false) delete env.CMDPOWER_TEST_METRICS
  else env.CMDPOWER_TEST_METRICS = '1'
  return await electron.launch({ args: ['.'], env })
}

async function createUserData(prefix: string): Promise<string> {
  return await mkdtemp(join(tmpdir(), prefix))
}

type MetricValues = Omit<SystemMetrics, 'source'>

/** 从主进程给渲染进程推一条 metrics:update，模拟采样器的输出；默认本机来源。 */
async function pushMetrics(
  app: ElectronApplication,
  values: MetricValues,
  source: MetricSource = { kind: 'local' },
): Promise<void> {
  await app.evaluate(({ BrowserWindow }, metrics) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) throw new Error('没有 BrowserWindow')
    win.webContents.send('metrics:update', metrics)
  }, { source, ...values })
}

/** 夹具 SSH 服务器为 `cat /proc/stat /proc/meminfo` 返回的远端 Linux 样本：每轮 +50%。 */
const sampleProc = (sample: number): string =>
  [
    `cpu  ${sample * 100} 0 0 ${sample * 100} 0 0 0 0 0 0`,
    'cpu0 0 0 0 0 0 0 0 0 0 0',
    'intr 1',
    'MemTotal:       16777216 kB',
    'MemFree:        14680064 kB',
    'MemAvailable:   12582912 kB',
  ].join('\n')

/** 取设计令牌在当前页面解析出的实际 rgb 值，断言真实着色而不是 CSS 源文本。 */
async function tokenColor(page: Page, token: string): Promise<string> {
  return await page.evaluate((name) => {
    const probe = document.createElement('span')
    probe.style.color = `var(${name})`
    document.body.append(probe)
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  }, token)
}

type MetricView = {
  kind: string | null
  label: string | null
  text: string | null
  level: string | null
  empty: string | null
  color: string | null
  fontVariantNumeric: string | null
  iconHidden: string | null
  iconWidth: number
  iconHeight: number
  x: number
  width: number
  valueX: number
  valueWidth: number
}

/** 一次读回三项指标的值节点与布局几何，供结构、着色与不抖动断言共用。 */
async function readMetrics(page: Page): Promise<MetricView[]> {
  return await page.getByTestId('statusbar').evaluate((bar) =>
    [...bar.querySelectorAll<HTMLElement>('.metric')].map((node) => {
      const value = node.querySelector<HTMLElement>('.metric__value')
      const icon = node.querySelector('svg')
      const rect = node.getBoundingClientRect()
      const valueRect = value?.getBoundingClientRect()
      const iconRect = icon?.getBoundingClientRect()
      const style = value ? getComputedStyle(value) : null
      return {
        kind: node.getAttribute('data-metric'),
        label: node.querySelector('.metric__label')?.textContent ?? null,
        text: value?.textContent ?? null,
        level: value?.getAttribute('data-level') ?? null,
        empty: value?.getAttribute('data-empty') ?? null,
        color: style?.color ?? null,
        fontVariantNumeric: style?.fontVariantNumeric ?? null,
        iconHidden: icon?.getAttribute('aria-hidden') ?? null,
        iconWidth: iconRect?.width ?? 0,
        iconHeight: iconRect?.height ?? 0,
        x: rect.x,
        width: rect.width,
        valueX: valueRect?.x ?? 0,
        valueWidth: valueRect?.width ?? 0,
      }
    }),
  )
}

function metricOf(metrics: MetricView[], kind: MetricKind): MetricView {
  const found = metrics.find((item) => item.kind === kind)
  if (!found) throw new Error(`状态栏缺少 ${kind} 指标`)
  return found
}

const METRIC_NAMES: MetricKind[] = ['network', 'cpu', 'memory']

type ExpectedMetric = {
  text: string
  level: MetricLevel
  /** 缺值显示中性色时传 true。 */
  empty?: boolean
  color?: string
}

/** 值节点同时带 data-testid 与 data-level；这里逐项断言文本、级别与实际颜色。 */
async function expectMetric(page: Page, kind: MetricKind, expected: ExpectedMetric): Promise<void> {
  const node = page.getByTestId(`metric-${kind}`)
  await expect(node).toHaveText(expected.text)
  await expect(node).toHaveAttribute('data-level', expected.level)
  if (expected.empty !== undefined) {
    await expect(node).toHaveAttribute('data-empty', expected.empty ? 'true' : 'false')
  }
  if (expected.color !== undefined) {
    expect(await node.evaluate((element) => getComputedStyle(element).color)).toBe(expected.color)
  }
}

test('本地会话：初始缺值显示中性 —，注入后按阈值着色，只有三项且右对齐', async () => {
  test.setTimeout(180_000)
  const userData = await createUserData('cmdpower-metrics-')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    const statusbar = page.getByTestId('statusbar')
    await expect(statusbar).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })

    const colors = {
      ok: await tokenColor(page, '--ok'),
      warn: await tokenColor(page, '--warn'),
      err: await tokenColor(page, '--err'),
      neutral: await tokenColor(page, '--ink-3'),
    }

    // —— 初始（本地会话）：三项都是缺值 —、data-level=ok、中性色、无琥珀/珊瑚 ——
    for (const kind of METRIC_NAMES) {
      await expectMetric(page, kind, {
        text: '—',
        level: 'ok',
        empty: true,
        color: colors.neutral,
      })
    }

    // —— 结构：只有三项指标，右对齐，左侧不渲染任何内容 ——
    const layout = await statusbar.evaluate((bar) => {
      const barRect = bar.getBoundingClientRect()
      const right = bar.querySelector<HTMLElement>('.statusbar__right')
      const rightRect = right?.getBoundingClientRect()
      const valueNodes = [...bar.querySelectorAll<HTMLElement>('[data-testid^="metric-"]')]
      const last = valueNodes.at(-1)?.getBoundingClientRect()
      return {
        directChildren: [...bar.children].map((child) => child.className),
        outsideText: [...bar.childNodes]
          .filter((node) => node !== right)
          .map((node) => node.textContent ?? '')
          .join('')
          .trim(),
        bar: { x: barRect.x, width: barRect.width, right: barRect.right },
        right: rightRect ? { x: rightRect.x, width: rightRect.width } : null,
        labels: [...bar.querySelectorAll('.metric__label')].map((node) => node.textContent ?? ''),
        kinds: [...bar.querySelectorAll('[data-metric]')].map((node) => node.getAttribute('data-metric')),
        separators: bar.querySelectorAll('.metric-sep').length,
        valueTestIds: valueNodes.map((node) => node.getAttribute('data-testid')),
        lastValueRight: last?.right ?? 0,
      }
    })
    expect(layout.directChildren).toEqual(['statusbar__right'])
    expect(layout.outsideText).toBe('')
    expect(layout.kinds).toEqual(['network', 'cpu', 'memory'])
    expect(layout.labels).toEqual(['Network', 'CPU', 'Memory'])
    expect(layout.valueTestIds).toEqual(['metric-network', 'metric-cpu', 'metric-memory'])
    expect(layout.separators).toBe(2)
    if (!layout.right) throw new Error('缺少右对齐容器')
    // 三项指标整体落在右半边，且最右数值贴近状态栏右内边距。
    expect(layout.right.x).toBeGreaterThan(layout.bar.x + layout.bar.width / 2)
    expect(layout.bar.right - layout.lastValueRight).toBeGreaterThanOrEqual(10)
    expect(layout.bar.right - layout.lastValueRight).toBeLessThanOrEqual(20)

    // —— 线性小图标、等宽数字 ——
    const initial = await readMetrics(page)
    expect(initial).toHaveLength(3)
    for (const item of initial) {
      expect(item.iconHidden).toBe('true')
      expect(item.iconWidth).toBeGreaterThanOrEqual(11)
      expect(item.iconWidth).toBeLessThanOrEqual(14)
      expect(item.iconHeight).toBeGreaterThanOrEqual(11)
      expect(item.iconHeight).toBeLessThanOrEqual(14)
      expect(item.fontVariantNumeric).toContain('tabular-nums')
    }

    // —— 注入：网络 24ms 正常、CPU 75% 警告、内存 4.8/16GB 正常 ——
    await pushMetrics(app, { cpu: 75, memoryUsed: 4.8, memoryTotal: 16, rtt: 24 })
    await expectMetric(page, 'network', { text: '24 ms', level: 'ok', empty: false, color: colors.ok })
    await expectMetric(page, 'cpu', { text: '75%', level: 'warn', empty: false, color: colors.warn })
    await expectMetric(page, 'memory', { text: '4.8 / 16 GB', level: 'ok', empty: false, color: colors.ok })

    // 越过阈值的只有 CPU：其余两项保持正常色，不出现琥珀/珊瑚。
    expect(await page.getByTestId('metric-network').evaluate((el) => getComputedStyle(el).color)).not.toBe(colors.warn)
    expect(await page.getByTestId('metric-memory').evaluate((el) => getComputedStyle(el).color)).not.toBe(colors.err)

    // 三项仍在同一组内，没有新增任何内容。
    expect(await page.locator('[data-testid="statusbar"] .metric').count()).toBe(3)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('阈值着色：警告用琥珀、异常用珊瑚红，只染越界的项', async () => {
  test.setTimeout(180_000)
  const userData = await createUserData('cmdpower-metrics-levels-')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('statusbar')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    const colors = {
      ok: await tokenColor(page, '--ok'),
      warn: await tokenColor(page, '--warn'),
      err: await tokenColor(page, '--err'),
    }

    // 边界下方：全部正常，三项都用正常色（不出现琥珀/珊瑚）。
    await pushMetrics(app, { cpu: 69, memoryUsed: 11.9, memoryTotal: 16, rtt: 49 })
    await expectMetric(page, 'network', { text: '49 ms', level: 'ok', color: colors.ok })
    await expectMetric(page, 'cpu', { text: '69%', level: 'ok', color: colors.ok })
    await expectMetric(page, 'memory', { text: '11.9 / 16 GB', level: 'ok', color: colors.ok })

    // 边界值：网络 50、CPU 70、内存 75%（12/16）进入警告。
    await pushMetrics(app, { cpu: 70, memoryUsed: 12, memoryTotal: 16, rtt: 50 })
    await expectMetric(page, 'network', { text: '50 ms', level: 'warn', color: colors.warn })
    await expectMetric(page, 'cpu', { text: '70%', level: 'warn', color: colors.warn })
    await expectMetric(page, 'memory', { text: '12.0 / 16 GB', level: 'warn', color: colors.warn })

    // 警告上边界：网络 150、CPU 90、内存 90%（14.4/16）。
    await pushMetrics(app, { cpu: 90, memoryUsed: 14.4, memoryTotal: 16, rtt: 150 })
    await expectMetric(page, 'network', { text: '150 ms', level: 'warn', color: colors.warn })
    await expectMetric(page, 'cpu', { text: '90%', level: 'warn', color: colors.warn })
    await expectMetric(page, 'memory', { text: '14.4 / 16 GB', level: 'warn', color: colors.warn })

    // 只有 CPU 越界：CPU 珊瑚红，网络/内存仍是正常色。
    await pushMetrics(app, { cpu: 95, memoryUsed: 4.8, memoryTotal: 16, rtt: 24 })
    await expectMetric(page, 'network', { text: '24 ms', level: 'ok', color: colors.ok })
    await expectMetric(page, 'cpu', { text: '95%', level: 'danger', color: colors.err })
    await expectMetric(page, 'memory', { text: '4.8 / 16 GB', level: 'ok', color: colors.ok })

    // 内存 95%（15.2/16）与网络 151ms 越界：三项都变珊瑚红。
    await pushMetrics(app, { cpu: 95, memoryUsed: 15.2, memoryTotal: 16, rtt: 151 })
    await expectMetric(page, 'network', { text: '151 ms', level: 'danger', color: colors.err })
    await expectMetric(page, 'cpu', { text: '95%', level: 'danger', color: colors.err })
    await expectMetric(page, 'memory', { text: '15.2 / 16 GB', level: 'danger', color: colors.err })
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('失败降级：任一项取不到时显示中性 —，其余项照常刷新', async () => {
  test.setTimeout(180_000)
  const userData = await createUserData('cmdpower-metrics-fallback-')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('statusbar')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
    const colors = {
      ok: await tokenColor(page, '--ok'),
      neutral: await tokenColor(page, '--ink-3'),
    }

    // 本地会话 rtt=null：网络 — 中性，CPU/内存照常刷新。
    await pushMetrics(app, { cpu: 42, memoryUsed: 8, memoryTotal: 16, rtt: null })
    await expectMetric(page, 'network', { text: '—', level: 'ok', empty: true, color: colors.neutral })
    await expectMetric(page, 'cpu', { text: '42%', level: 'ok', empty: false, color: colors.ok })
    await expectMetric(page, 'memory', { text: '8.0 / 16 GB', level: 'ok', empty: false, color: colors.ok })

    // CPU 与 memoryUsed 缺失：只有网络可用。
    await pushMetrics(app, { cpu: null, memoryUsed: null, memoryTotal: 16, rtt: 24 })
    await expectMetric(page, 'network', { text: '24 ms', level: 'ok', empty: false, color: colors.ok })
    await expectMetric(page, 'cpu', { text: '—', level: 'ok', empty: true, color: colors.neutral })
    await expectMetric(page, 'memory', { text: '—', level: 'ok', empty: true, color: colors.neutral })

    // memoryTotal 缺失：内存无法组成两端数字，同样降级为中性 —。
    await pushMetrics(app, { cpu: 10, memoryUsed: 4.8, memoryTotal: null, rtt: null })
    await expectMetric(page, 'network', { text: '—', level: 'ok', empty: true, color: colors.neutral })
    await expectMetric(page, 'cpu', { text: '10%', level: 'ok', empty: false, color: colors.ok })
    await expectMetric(page, 'memory', { text: '—', level: 'ok', empty: true, color: colors.neutral })

    // 0 是有效读数而不是缺值。
    await pushMetrics(app, { cpu: 0, memoryUsed: 0, memoryTotal: 16, rtt: 0 })
    await expectMetric(page, 'network', { text: '0 ms', level: 'ok', empty: false, color: colors.ok })
    await expectMetric(page, 'cpu', { text: '0%', level: 'ok', empty: false, color: colors.ok })
    await expectMetric(page, 'memory', { text: '0.0 / 16 GB', level: 'ok', empty: false, color: colors.ok })

    // 状态栏整体未消失，也没有弹错误条。
    await expect(page.getByTestId('statusbar')).toBeVisible()
    expect(await page.locator('[data-testid="statusbar"] .metric').count()).toBe(3)
    expect(await page.locator('.banner--error').count()).toBe(0)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('刷新不抖动：两位数变三位数时三项的位置与宽度保持不变', async () => {
  test.setTimeout(180_000)
  const userData = await createUserData('cmdpower-metrics-stable-')
  const app = await launch(userData)
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('statusbar')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })

    await pushMetrics(app, { cpu: 5, memoryUsed: 4.8, memoryTotal: 16, rtt: 24 })
    await expectMetric(page, 'network', { text: '24 ms', level: 'ok' })
    await expectMetric(page, 'cpu', { text: '5%', level: 'ok' })
    await expectMetric(page, 'memory', { text: '4.8 / 16 GB', level: 'ok' })
    const short = await readMetrics(page)

    await pushMetrics(app, { cpu: 100, memoryUsed: 12.4, memoryTotal: 16, rtt: 155 })
    await expectMetric(page, 'network', { text: '155 ms', level: 'danger' })
    await expectMetric(page, 'cpu', { text: '100%', level: 'danger' })
    await expectMetric(page, 'memory', { text: '12.4 / 16 GB', level: 'warn' })
    const long = await readMetrics(page)

    for (const kind of METRIC_NAMES) {
      const before = metricOf(short, kind)
      const after = metricOf(long, kind)
      // 指标项与值节点的左右边缘都不移动：数值变长只占用预留宽度。
      expect(Math.abs(after.x - before.x), `${kind} 项 x`).toBeLessThanOrEqual(0.5)
      expect(Math.abs(after.width - before.width), `${kind} 项宽`).toBeLessThanOrEqual(0.5)
      expect(Math.abs(after.valueX - before.valueX), `${kind} 数值 x`).toBeLessThanOrEqual(0.5)
      expect(Math.abs(after.valueWidth - before.valueWidth), `${kind} 数值宽`).toBeLessThanOrEqual(0.5)
    }
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('切换会话：setTarget 跟随活动页签（SSH 传 hostId + sessionId、本地传 local），失败静默', async () => {
  test.setTimeout(180_000)
  const server: TestServer = await startTestSshServer({ sftp: new VirtualFs({ '/etc': 'dir' }) })
  const userData = await createUserData('cmdpower-metrics-target-')
  try {
    await mkdir(join(userData, '.ssh'), { recursive: true })
    await writeFile(
      join(userData, '.ssh', 'config'),
      ['Host imported-box', '  HostName 127.0.0.1', `  Port ${server.port}`, '  User tester', ''].join('\n'),
      'utf8',
    )
    const app = await launch(userData)
    try {
      const page = await app.firstWindow()
      await expect(page.getByTestId('ctxbar-name')).toHaveText('本地终端', { timeout: 20_000 })
      await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })

      // 主进程监听 metrics:setTarget，记录目标并固定返回失败：同时验证「吞错不弹窗」。
      await app.evaluate(({ ipcMain }) => {
        const state = globalThis as { __metricTargets?: unknown[] }
        state.__metricTargets = []
        ipcMain.removeHandler('metrics:setTarget')
        ipcMain.handle('metrics:setTarget', (_event, target: unknown) => {
          state.__metricTargets?.push(target)
          return { ok: false, code: 'E_TEST_METRICS_TARGET', message: '模拟 setTarget 失败' }
        })
      })
      type RecordedTarget = { kind: string; hostId?: string; sessionId?: string | null }
      const targets = (): Promise<RecordedTarget[]> =>
        app.evaluate(() => (globalThis as { __metricTargets?: unknown[] }).__metricTargets ?? []) as Promise<RecordedTarget[]>

      // —— 打开一台已连接 SSH 会话：先以 null 进 connecting，连接后传该会话 id ——
      await page.getByRole('button', { name: '主机' }).click()
      const hostsDialog = page.getByRole('dialog', { name: '主机管理' })
      await hostsDialog.getByRole('button', { name: /imported-box/ }).click()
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
      await expect(page.getByTestId('ctxbar-name')).toHaveText('imported-box', { timeout: 20_000 })

      await expect
        .poll(
          async () => {
            const last = (await targets()).at(-1)
            return last?.kind === 'ssh' && typeof last.sessionId === 'string' && last.sessionId.length > 0
          },
          { timeout: 20_000 },
        )
        .toBe(true)
      const sshTarget = (await targets()).at(-1)
      expect(sshTarget).toMatchObject({ kind: 'ssh', hostId: 'ssh-config:imported-box' })
      expect(sshTarget?.sessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
      // 连接建立前的 connecting 阶段也应上报同一 hostId + sessionId:null（渲染层此时显示 —）。
      expect(
        (await targets()).some(
          (target) => target.kind === 'ssh' && target.hostId === 'ssh-config:imported-box' && target.sessionId === null,
        ),
      ).toBe(true)

      // —— 切回本地会话：目标变回 local，不把本地会话 id 传出去 ——
      await page.getByRole('tab', { name: '本地终端', exact: true }).click()
      await expect(page.getByTestId('ctxbar-name')).toHaveText('本地终端', { timeout: 20_000 })
      await expect.poll(async () => (await targets()).at(-1)?.kind, { timeout: 20_000 }).toBe('local')

      const recorded = await targets()
      expect(recorded.at(-1)).toEqual({ kind: 'local' })
      const sshTargets = recorded.filter((target) => target.kind === 'ssh')
      expect(sshTargets.length).toBeGreaterThan(0)
      expect(sshTargets.every((target) => target.hostId === 'ssh-config:imported-box')).toBe(true)
      const sessionIds = sshTargets
        .map((target) => target.sessionId)
        .filter((id): id is string => typeof id === 'string')
      expect(sessionIds.length).toBeGreaterThan(0)
      expect(sessionIds.every((id) => id === sshTarget?.sessionId)).toBe(true)

      // setTarget 被主进程拒绝：不弹错误条、不弹窗，状态栏仍渲染（注入事件照常生效）。
      expect(await page.locator('.banner--error').count()).toBe(0)
      expect(await page.getByRole('dialog').count()).toBe(0)
      await pushMetrics(app, { cpu: 37, memoryUsed: 4.8, memoryTotal: 16, rtt: null })
      await expectMetric(page, 'network', { text: '—', level: 'ok', empty: true })
      await expectMetric(page, 'cpu', { text: '37%', level: 'ok', empty: false })
    } finally {
      await app.close()
    }
  } finally {
    await server.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('SSH 页签：CPU/内存归属提示、忽略旧来源的更新，切换先清为 —', async () => {
  test.setTimeout(180_000)
  const server: TestServer = await startTestSshServer({ sftp: new VirtualFs({ '/etc': 'dir' }) })
  const userData = await createUserData('cmdpower-metrics-source-')
  try {
    await mkdir(join(userData, '.ssh'), { recursive: true })
    await writeFile(
      join(userData, '.ssh', 'config'),
      ['Host imported-box', '  HostName 127.0.0.1', `  Port ${server.port}`, '  User tester', ''].join('\n'),
      'utf8',
    )
    const app = await launch(userData)
    try {
      const page = await app.firstWindow()
      await expect(page.getByTestId('statusbar')).toBeVisible({ timeout: 20_000 })
      await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
      const cpu = page.getByTestId('metric-cpu')
      const memory = page.getByTestId('metric-memory')
      const network = page.getByTestId('metric-network')

      // 本地：归属提示在本机；Network 不加归属提示。
      await expect(cpu).toHaveAttribute('title', '来自本机的整机指标')
      await expect(memory).toHaveAttribute('title', '来自本机的整机指标')
      expect(await network.getAttribute('title')).toBeNull()
      await pushMetrics(app, { cpu: 12, memoryUsed: 4.8, memoryTotal: 16, rtt: null })
      await expectMetric(page, 'cpu', { text: '12%', level: 'ok', empty: false })
      await expect(memory).toHaveText('4.8 / 16 GB')

      // 打开并连上一台 SSH 主机；CMDPOWER_TEST_METRICS=1 下主进程只处理 setTarget，不自动采样。
      await page.getByRole('button', { name: '主机' }).click()
      const hostsDialog = page.getByRole('dialog', { name: '主机管理' })
      await hostsDialog.getByRole('button', { name: /imported-box/ }).click()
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
      await expect(page.getByTestId('ctxbar-name')).toHaveText('imported-box', { timeout: 20_000 })

      // 切到 SSH 页签：旧本机读数立即不再显示，归属提示换成目标地址。
      await expect(cpu).toHaveText('—', { timeout: 3_000 })
      await expect(memory).toHaveText('—')
      await expect(cpu).toHaveAttribute('data-empty', 'true')
      await expect(cpu).toHaveAttribute('title', '来自 127.0.0.1 的整机指标')
      await expect(memory).toHaveAttribute('title', '来自 127.0.0.1 的整机指标')

      // 主进程仍发来本机来源的在途更新：必须忽略。
      await pushMetrics(app, { cpu: 99, memoryUsed: 15.9, memoryTotal: 16, rtt: 5 })
      await expect(cpu).toHaveText('—')
      await expect(memory).toHaveText('—')
      await expect(network).toHaveText('—')

      // 当前 SSH 来源的更新照常显示与着色。
      const remote: MetricSource = { kind: 'ssh', hostId: 'ssh-config:imported-box' }
      await pushMetrics(app, { cpu: 37, memoryUsed: 4.8, memoryTotal: 16, rtt: 24 }, remote)
      await expectMetric(page, 'cpu', { text: '37%', level: 'ok', empty: false })
      await expect(memory).toHaveText('4.8 / 16 GB')
      await expect(network).toHaveText('24 ms')

      // 再发本机来源：仍被忽略。
      await pushMetrics(app, { cpu: 99, memoryUsed: 15.9, memoryTotal: 16, rtt: 5 })
      await expect(cpu).toHaveText('37%')
      await expect(memory).toHaveText('4.8 / 16 GB')

      // 切回本地：SSH 来源的旧值立即消失；本机来源更新重新被接受。
      await page.getByRole('tab', { name: '本地终端', exact: true }).click()
      await expect(page.getByTestId('ctxbar-name')).toHaveText('本地终端', { timeout: 20_000 })
      await expect(cpu).toHaveText('—', { timeout: 3_000 })
      await expect(memory).toHaveText('—')
      await expect(cpu).toHaveAttribute('title', '来自本机的整机指标')
      await pushMetrics(app, { cpu: 21, memoryUsed: 8.1, memoryTotal: 16, rtt: null })
      await expectMetric(page, 'cpu', { text: '21%', level: 'ok', empty: false })
      await expect(memory).toHaveText('8.1 / 16 GB')
    } finally {
      await app.close()
    }
  } finally {
    await server.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('真实采样：SSH 显示远端服务器整机 CPU/内存与 RTT，切回本地恢复本机值', async () => {
  test.setTimeout(180_000)
  const remoteCommands: string[] = []
  let samples = 0
  const server: TestServer = await startTestSshServer({
    sftp: new VirtualFs({ '/etc': 'dir' }),
    exec: (command) => {
      remoteCommands.push(command)
      if (command === 'echo') return { stdout: 'echo\n', code: 0 }
      if (command === 'cat /proc/stat /proc/meminfo') {
        samples += 1
        return { stdout: sampleProc(samples), code: 0 }
      }
      return { stdout: '', code: 1 }
    },
  })
  const userData = await createUserData('cmdpower-metrics-real-')
  try {
    await mkdir(join(userData, '.ssh'), { recursive: true })
    await writeFile(
      join(userData, '.ssh', 'config'),
      ['Host imported-box', '  HostName 127.0.0.1', `  Port ${server.port}`, '  User tester', ''].join('\n'),
      'utf8',
    )
    // 不设 CMDPOWER_TEST_METRICS：真实采样器启动，CPU/内存与 RTT 都走 sessions.exec。
    const app = await launch(userData, { testMetrics: false })
    try {
      const page = await app.firstWindow()
      const network = page.getByTestId('metric-network')
      const cpu = page.getByTestId('metric-cpu')
      const memory = page.getByTestId('metric-memory')
      await expect(page.getByTestId('statusbar')).toBeVisible({ timeout: 20_000 })
      await expect(page.getByTestId('ctxbar-name')).toHaveText('本地终端', { timeout: 20_000 })
      await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })

      // 本地会话：主进程不探测网络；CPU/内存是本机值，总内存不是夹具的 16 GB。
      await expect(network).toHaveText('—', { timeout: 10_000 })
      await expect(network).toHaveAttribute('data-level', 'ok')
      await expect(network).toHaveAttribute('data-empty', 'true')
      await expect(memory).toHaveText(/^[\d.]+ \/ [\d.]+ GB$/, { timeout: 10_000 })
      await expect(cpu).toHaveText(/^\d+%$/, { timeout: 10_000 })
      const localMemory = (await memory.textContent()) ?? ''
      const localTotal = localMemory.split(' / ')[1] ?? ''
      expect(localTotal).not.toBe('16 GB')
      await expect(memory).toHaveAttribute('title', '来自本机的整机指标')

      // 连上 SSH 会话：采样器下一轮在既有连接上读 /proc，显示远端整机值。
      await page.getByRole('button', { name: '主机' }).click()
      const hostsDialog = page.getByRole('dialog', { name: '主机管理' })
      await hostsDialog.getByRole('button', { name: /imported-box/ }).click()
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
      await expect(page.getByTestId('ctxbar-name')).toHaveText('imported-box', { timeout: 20_000 })

      // 远端整机值：内存 4.0/16 GB（本机 31.7 一类总量不可能匹配），CPU 差分 50%。
      await expect(memory).toHaveText('4.0 / 16 GB', { timeout: 20_000 })
      await expect(cpu).toHaveText('50%', { timeout: 20_000 })
      await expect(memory).toHaveAttribute('title', '来自 127.0.0.1 的整机指标')
      await expect(cpu).toHaveAttribute('title', '来自 127.0.0.1 的整机指标')
      await expect(memory).toHaveAttribute('data-empty', 'false')

      // 真实 RTT 照常（环回 <50ms → ok）。
      await expect(network).toHaveText(/^\d+ ms$/, { timeout: 20_000 })
      await expect(network).toHaveAttribute('data-level', 'ok')
      await expect(network).toHaveAttribute('data-empty', 'false')
      expect(remoteCommands).toContain('cat /proc/stat /proc/meminfo')
      expect(remoteCommands).toContain('echo')

      // 切回本地：旧 RTT 与远端 CPU/内存立即消失，恢复本机值（不再显示夹具的 16 GB）。
      await page.getByRole('tab', { name: '本地终端', exact: true }).click()
      await expect(page.getByTestId('ctxbar-name')).toHaveText('本地终端', { timeout: 20_000 })
      await expect(network).toHaveText('—', { timeout: 3_000 })
      await expect(network).toHaveAttribute('data-empty', 'true')
      await expect(memory).toHaveAttribute('title', '来自本机的整机指标')
      await expect
        .poll(async () => ((await memory.textContent()) ?? '').endsWith(`/ ${localTotal}`), { timeout: 5_000 })
        .toBe(true)
      await expect(memory).not.toHaveText('4.0 / 16 GB')
      await expect(cpu).toHaveText(/^\d+%$/, { timeout: 5_000 })

      // 切回 SSH：重新显示远端整机值（重新建 CPU 基线后再出 50%）与 RTT。
      await page.getByRole('tab', { name: /imported-box$/ }).click()
      await expect(page.getByTestId('ctxbar-name')).toHaveText('imported-box', { timeout: 20_000 })
      await expect(memory).toHaveText('4.0 / 16 GB', { timeout: 20_000 })
      await expect(cpu).toHaveText('50%', { timeout: 20_000 })
      await expect(network).toHaveText(/^\d+ ms$/, { timeout: 20_000 })
      await expect(network).toHaveAttribute('data-level', 'ok')
    } finally {
      await app.close()
    }
  } finally {
    await server.close()
    await rm(userData, { recursive: true, force: true })
  }
})
