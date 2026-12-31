import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { launchThemeApp } from '../helpers/theme-harness'
import { chooseOption } from '../helpers/select'

const PANEL = '[data-testid="files-pane"][aria-hidden="false"]'
const GUIDE_COLORS = {
  dark: 'rgba(255, 255, 255, 0.18)',
  light: 'rgb(167, 186, 181)',
} as const
const GEOMETRY = {
  small: { rowHeight: 24, tailTop: 18, columns: [14, 28, 42], branchWidth: 22 },
  medium: { rowHeight: 28, tailTop: 21, columns: [15, 29, 43], branchWidth: 23 },
  large: { rowHeight: 31, tailTop: 23.5, columns: [16, 30, 44], branchWidth: 24 },
} as const
const ROW_EXPECTATIONS = [
  { key: 'project', depth: 0, hasDescendants: true, guideEnd: 'none' },
  { key: 'src', depth: 1, hasDescendants: true, guideEnd: 'none' },
  { key: 'nested', depth: 2, hasDescendants: true, guideEnd: 'none' },
  { key: 'leaf', depth: 3, hasDescendants: false, guideEnd: 'plain' },
  { key: 'needle', depth: 3, hasDescendants: false, guideEnd: 'elbow' },
  { key: 'index', depth: 2, hasDescendants: false, guideEnd: 'elbow' },
  { key: 'readme', depth: 1, hasDescendants: false, guideEnd: 'elbow' },
  { key: 'top', depth: 0, hasDescendants: false, guideEnd: 'none' },
] as const

type Tier = keyof typeof GEOMETRY
type Theme = keyof typeof GUIDE_COLORS
type BranchMode = (typeof ROW_EXPECTATIONS)[number]['guideEnd']
type LineBox = {
  left: number
  top: number
  bottom: number
  width: number
  height: number
  background: string
  pointerEvents: string
  ariaHidden: string | null
  borderLeftColor: string
  borderBottomColor: string
  borderBottomLeftRadius: string
}
type GuideBox = LineBox & { level: number }
type MeteredRow = {
  testId: string
  top: number
  bottom: number
  height: number
  iconLeft: number
  guides: GuideBox[]
  branches: LineBox[]
  elbows: GuideBox[]
}
type FixturePaths = {
  project: string
  src: string
  nested: string
  leaf: string
  needle: string
  index: string
  readme: string
  top: string
}

function activePanel(page: Page): Locator {
  return page.locator(PANEL)
}

function rowId(path: string): string {
  return `tree-row-${path}`
}

function row(panel: Locator, path: string): Locator {
  return panel.getByTestId(rowId(path))
}

function rowBox(rows: MeteredRow[], path: string): MeteredRow {
  const found = rows.find((item) => item.testId === rowId(path))
  if (!found) throw new Error(`未找到已挂载的树行：${path}`)
  return found
}

async function measureTree(panel: Locator): Promise<MeteredRow[]> {
  return await panel.locator('.file-row').evaluateAll((elements) =>
    elements.map((element) => {
      const box = element.getBoundingClientRect()
      const measure = (line: HTMLElement) => {
        const rect = line.getBoundingClientRect()
        const style = getComputedStyle(line)
        return {
          left: rect.left - box.left,
          top: rect.top - box.top,
          bottom: rect.bottom - box.top,
          width: rect.width,
          height: rect.height,
          background: style.backgroundColor,
          pointerEvents: style.pointerEvents,
          ariaHidden: line.getAttribute('aria-hidden'),
          borderLeftColor: style.borderLeftColor,
          borderBottomColor: style.borderBottomColor,
          borderBottomLeftRadius: style.borderBottomLeftRadius,
        }
      }
      const guides = Array.from(element.querySelectorAll<HTMLElement>('.file-row__guide--vertical')).map((guide) => {
        return {
          level: Number(guide.dataset.guideLevel),
          ...measure(guide),
        }
      })
      const branches = Array.from(element.querySelectorAll<HTMLElement>('.file-row__guide--horizontal')).map(measure)
      const elbows = Array.from(element.querySelectorAll<HTMLElement>('.file-row__guide--elbow')).map((elbow) => {
        return {
          level: Number(elbow.dataset.guideLevel),
          ...measure(elbow),
        }
      })
      const icon = element.querySelector<HTMLElement>('.file-row__icon')
      return {
        testId: element.getAttribute('data-testid') ?? '',
        top: box.top,
        bottom: box.bottom,
        height: box.height,
        iconLeft: icon ? icon.getBoundingClientRect().left - box.left : Number.NaN,
        guides,
        branches,
        elbows,
      }
    }),
  )
}

function expectClose(actual: number, expected: number, label: string): void {
  expect(Math.abs(actual - expected), `${label}: 期望 ${expected}，实际 ${actual}`).toBeLessThanOrEqual(0.05)
}

function expectedGuides(tier: Tier, depth: number, hasDescendants: boolean): { level: number; left: number; top: number }[] {
  const geometry = GEOMETRY[tier]
  const column = (level: number): number => {
    const value = geometry.columns[level]
    if (value === undefined) throw new Error(`${tier} 档没有第 ${level} 列引导线`)
    return value
  }
  const guides = Array.from({ length: depth }, (_, level) => ({ level, left: column(level), top: 0 }))
  if (hasDescendants) guides.push({ level: depth, left: column(depth), top: geometry.tailTop })
  return guides
}

function expectedBranch(tier: Tier, depth: number): { left: number; top: number; width: number } | undefined {
  if (depth === 0) return undefined
  const geometry = GEOMETRY[tier]
  const left = geometry.columns[depth - 1]
  if (left === undefined) throw new Error(`${tier} 档没有第 ${depth - 1} 列父引导线`)
  return { left, top: geometry.rowHeight / 2, width: geometry.branchWidth }
}

function expectRowGeometry(
  rows: MeteredRow[],
  tier: Tier,
  theme: Theme,
  path: string,
  depth: number,
  hasDescendants: boolean,
  guideEnd: BranchMode,
): void {
  const geometry = GEOMETRY[tier]
  const actual = rowBox(rows, path)
  const expected = expectedGuides(tier, depth, hasDescendants).filter(
    (guide) => !(guideEnd === 'elbow' && guide.level === depth - 1),
  )
  expectClose(actual.height, geometry.rowHeight, `${path} 行高`)
  expect(actual.guides.map((guide) => guide.level), `${path} 的引导线层级`).toEqual(expected.map((guide) => guide.level))
  expected.forEach((want, index) => {
    const got = actual.guides[index]!
    expectClose(got.left, want.left, `${path} L${want.level} 的横向位置`)
    expectClose(got.top, want.top, `${path} L${want.level} 的起点`)
    expectClose(got.bottom, geometry.rowHeight, `${path} L${want.level} 应延伸到行底`)
    expectClose(got.height, geometry.rowHeight - want.top, `${path} L${want.level} 的长度`)
    expectClose(got.width, 1, `${path} L${want.level} 的线宽`)
    expect(got.background, `${path} L${want.level} 的颜色`).toBe(GUIDE_COLORS[theme])
    expect(got.pointerEvents, `${path} L${want.level} 不接收指针`).toBe('none')
    expect(got.ariaHidden, `${path} L${want.level} 对无障碍树隐藏`).toBe('true')
  })

  const branch = expectedBranch(tier, depth)
  if (guideEnd === 'none') {
    expect(actual.branches, `${path} 不应有普通横向指引`).toHaveLength(0)
    expect(actual.elbows, `${path} 不应有圆角收尾`).toHaveLength(0)
    return
  }
  if (!branch) throw new Error(`${path}: ${guideEnd} 只允许出现在非顶层行`)

  if (guideEnd === 'elbow') {
    expect(actual.branches, `${path} 的末尾文件不应再有普通横向指引`).toHaveLength(0)
    expect(actual.elbows, `${path} 应有一条圆角收尾`).toHaveLength(1)
    const elbow = actual.elbows[0]!
    expect(elbow.level, `${path} 圆角收尾所在的父列`).toBe(depth - 1)
    expectClose(elbow.left, branch.left, `${path} 圆角收尾应从直接父列出发`)
    expectClose(elbow.top, 0, `${path} 圆角收尾应从行顶延续父列`)
    expectClose(elbow.width, branch.width, `${path} 圆角收尾的水平长度`)
    expectClose(elbow.height, branch.top + 1, `${path} 圆角收尾的竖向长度应到横线中心`)
    expectClose(elbow.bottom, branch.top + 1, `${path} 圆角收尾的下边缘`)
    expect(elbow.borderLeftColor, `${path} 圆角收尾竖边颜色`).toBe(GUIDE_COLORS[theme])
    expect(elbow.borderBottomColor, `${path} 圆角收尾横边颜色`).toBe(GUIDE_COLORS[theme])
    expect(elbow.borderBottomLeftRadius, `${path} 圆角收尾的内圆角`).toBe('4px')
    expect(elbow.pointerEvents, `${path} 圆角收尾不接收指针`).toBe('none')
    expect(elbow.ariaHidden, `${path} 圆角收尾对无障碍树隐藏`).toBe('true')
    expectClose(actual.iconLeft - (elbow.left + elbow.width), 4, `${path} 圆角收尾应在图标左缘前 4px 停笔`)
    return
  }

  expect(actual.elbows, `${path} 普通文件不应有圆角收尾`).toHaveLength(0)
  expect(actual.branches, `${path} 应有一条横向指引`).toHaveLength(1)
  const got = actual.branches[0]!
  expectClose(got.left, branch.left, `${path} 横向指引应从直接父列出发`)
  expectClose(got.top, branch.top, `${path} 横向指引应在行垂直中心`)
  expectClose(got.width, branch.width, `${path} 横向指引的长度`)
  expectClose(got.height, 1, `${path} 横向指引的线宽`)
  expectClose(got.bottom, branch.top + 1, `${path} 横向指引的下边缘`)
  expectClose(actual.iconLeft - (got.left + got.width), 4, `${path} 横向指引应在图标左缘前 4px 停笔`)
  expect(got.background, `${path} 横向指引的颜色`).toBe(GUIDE_COLORS[theme])
  expect(got.pointerEvents, `${path} 横向指引不接收指针`).toBe('none')
  expect(got.ariaHidden, `${path} 横向指引对无障碍树隐藏`).toBe('true')
}

function expectRowsContiguous(rows: MeteredRow[], tier: Tier): void {
  const { rowHeight } = GEOMETRY[tier]
  for (let index = 0; index < rows.length; index += 1) {
    const current = rows[index]!
    expectClose(current.height, rowHeight, `第 ${index} 行高`)
    if (index === 0) continue
    const previous = rows[index - 1]!
    expectClose(current.top - previous.top, rowHeight, `第 ${index - 1} → ${index} 行步进`)
  }
}

function guideSegments(rows: MeteredRow[], level: number): { top: number; bottom: number }[] {
  return rows
    .flatMap((item) => [
      ...item.guides.filter((guide) => guide.level === level).map((guide) => ({
        top: item.top + guide.top,
        bottom: item.top + guide.bottom,
      })),
      ...item.elbows.filter((elbow) => elbow.level === level).map((elbow) => ({
        top: item.top + elbow.top,
        bottom: item.top + elbow.bottom,
      })),
    ])
    .sort((left, right) => left.top - right.top)
}

function expectContinuous(rows: MeteredRow[], level: number): { top: number; bottom: number }[] {
  const segments = guideSegments(rows, level)
  expect(segments.length, `L${level} 至少应有一段`).toBeGreaterThan(0)
  for (let index = 1; index < segments.length; index += 1) {
    expectClose(segments[index]!.top, segments[index - 1]!.bottom, `L${level} 第 ${index} 段应无缝续接`)
  }
  return segments
}

function elbowBottomOf(rows: MeteredRow[], path: string): number {
  const target = rowBox(rows, path)
  const elbow = target.elbows[0]
  if (!elbow) throw new Error(`${path} 没有圆角收尾`)
  return target.top + elbow.bottom
}

async function seedNestedProject(home: string): Promise<FixturePaths> {
  const project = join(home, 'project')
  const src = join(project, 'src')
  const nested = join(src, 'nested')
  await mkdir(join(project, 'empty'), { recursive: true })
  await mkdir(nested, { recursive: true })
  const paths: FixturePaths = {
    project,
    src,
    nested,
    leaf: join(nested, 'leaf.ts'),
    needle: join(nested, 'needle.ts'),
    index: join(src, 'index.ts'),
    readme: join(project, 'readme.md'),
    top: join(home, 'top.txt'),
  }
  await writeFile(paths.leaf, 'export const leaf = 1\n', 'utf8')
  await writeFile(paths.needle, 'export const needle = 1\n', 'utf8')
  await writeFile(paths.index, 'export const index = 1\n', 'utf8')
  await writeFile(paths.readme, '# project\n', 'utf8')
  await writeFile(paths.top, 'top\n', 'utf8')
  return paths
}

async function launchReady(
  home: string,
  userData: string,
  settings: Record<string, unknown>,
): Promise<{ app: ElectronApplication; page: Page; panel: Locator }> {
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ localShell: 'cmd.exe', ...settings }), 'utf8')
  const app = await launchThemeApp(userData, { home })
  const page = await app.firstWindow()
  await expect(page.getByRole('tab', { name: '本地终端', exact: true })).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 20_000 })
  const panel = activePanel(page)
  await expect(panel).toBeVisible({ timeout: 20_000 })
  return { app, page, panel }
}

async function waitForLeafGeometry(panel: Locator, tier: Tier, leaf: string): Promise<void> {
  const geometry = GEOMETRY[tier]
  await expect
    .poll(async () => {
      const tree = await measureTree(panel)
      const leafRow = tree.find((item) => item.testId === rowId(leaf))
      return leafRow
        ? {
            height: leafRow.height,
            levels: leafRow.guides.map((guide) => guide.level),
            top: leafRow.guides[0]?.top,
            branches: leafRow.branches.map((branch) => branch.width),
            elbows: leafRow.elbows.map((elbow) => elbow.width),
          }
        : null
    })
    .toEqual({ height: geometry.rowHeight, levels: [0, 1, 2], top: 0, branches: [geometry.branchWidth], elbows: [] })
}

async function expectTierGeometry(
  panel: Locator,
  paths: FixturePaths,
  tier: Tier,
  theme: Theme,
): Promise<void> {
  await waitForLeafGeometry(panel, tier, paths.leaf)
  const tree = await measureTree(panel)
  expectRowsContiguous(tree, tier)
  for (const expectation of ROW_EXPECTATIONS) {
    expectRowGeometry(
      tree,
      tier,
      theme,
      paths[expectation.key],
      expectation.depth,
      expectation.hasDescendants,
      expectation.guideEnd,
    )
  }
}

test('缩进引导线按可见祖先连续绘制，折叠与搜索不残留，恢复目录树后重现', async () => {
  test.setTimeout(180_000)
  const home = await mkdtemp(join(tmpdir(), 'cmdpower-tree-guides-home-'))
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-tree-guides-data-'))
  let app: ElectronApplication | undefined
  try {
    const paths = await seedNestedProject(home)
    const launched = await launchReady(home, userData, {})
    app = launched.app
    const { panel } = launched
    const project = row(panel, paths.project)
    const src = row(panel, paths.src)
    const nested = row(panel, paths.nested)
    await expect(project).toBeVisible({ timeout: 20_000 })
    await expect(panel.locator('.file-row__guide')).toHaveCount(0)

    await project.click()
    await expect(row(panel, join(paths.project, 'empty'))).toBeVisible({ timeout: 10_000 })
    await expect(row(panel, paths.readme)).toBeVisible()
    let tree = await measureTree(panel)
    expectRowsContiguous(tree, 'small')
    expectRowGeometry(tree, 'small', 'dark', paths.project, 0, true, 'none')
    expectRowGeometry(tree, 'small', 'dark', join(paths.project, 'empty'), 1, false, 'none')
    expectRowGeometry(tree, 'small', 'dark', paths.src, 1, false, 'none')
    expectRowGeometry(tree, 'small', 'dark', paths.readme, 1, false, 'elbow')
    expectRowGeometry(tree, 'small', 'dark', paths.top, 0, false, 'none')
    let level0 = expectContinuous(tree, 0)
    expectClose(level0[0]!.top, rowBox(tree, paths.project).top + GEOMETRY.small.tailTop, '根线从 project 的箭头槽下方开始')
    expectClose(level0.at(-1)!.bottom, elbowBottomOf(tree, paths.readme), 'project 的线在 readme.md 的横线中心圆角收尾')

    await src.click()
    await expect(row(panel, paths.nested)).toBeVisible({ timeout: 10_000 })
    await expect(row(panel, paths.index)).toBeVisible()
    tree = await measureTree(panel)
    expectRowsContiguous(tree, 'small')
    expectRowGeometry(tree, 'small', 'dark', paths.src, 1, true, 'none')
    expectRowGeometry(tree, 'small', 'dark', paths.nested, 2, false, 'none')
    expectRowGeometry(tree, 'small', 'dark', paths.index, 2, false, 'elbow')
    expectRowGeometry(tree, 'small', 'dark', paths.readme, 1, false, 'elbow')
    let level1 = expectContinuous(tree, 1)
    expectClose(level1.at(-1)!.bottom, elbowBottomOf(tree, paths.index), 'src 的线在 index.ts 的横线中心圆角收尾')
    expect(guideSegments(tree, 1).some((item) => item.top >= rowBox(tree, paths.readme).top - 0.05)).toBe(false)

    await nested.click()
    await expect(row(panel, paths.leaf)).toBeVisible({ timeout: 10_000 })
    await expect(row(panel, paths.needle)).toBeVisible()
    tree = await measureTree(panel)
    expectRowsContiguous(tree, 'small')
    for (const expectation of ROW_EXPECTATIONS) {
      expectRowGeometry(
        tree,
        'small',
        'dark',
        paths[expectation.key],
        expectation.depth,
        expectation.hasDescendants,
        expectation.guideEnd,
      )
    }
    level0 = expectContinuous(tree, 0)
    level1 = expectContinuous(tree, 1)
    const level2 = expectContinuous(tree, 2)
    expectClose(level0.at(-1)!.bottom, elbowBottomOf(tree, paths.readme), 'project 的线贯穿全部后代并在 readme.md 圆角收尾')
    expectClose(level1.at(-1)!.bottom, elbowBottomOf(tree, paths.index), 'src 的线贯穿 nested 与 index.ts 并圆角收尾')
    expectClose(level2.at(-1)!.bottom, elbowBottomOf(tree, paths.needle), 'nested 的线在 needle.ts 圆角收尾')

    await src.click()
    await expect(row(panel, paths.nested)).toHaveCount(0)
    tree = await measureTree(panel)
    expectRowsContiguous(tree, 'small')
    expectRowGeometry(tree, 'small', 'dark', paths.src, 1, false, 'none')
    expect(new Set(tree.flatMap((item) => item.guides.map((guide) => guide.level)))).toEqual(new Set([0]))

    await src.click()
    await expect(row(panel, paths.leaf)).toBeVisible({ timeout: 10_000 })
    await waitForLeafGeometry(panel, 'small', paths.leaf)
    await panel.getByTestId('files-search').click()
    const input = panel.getByTestId('files-search-input')
    await input.fill('needle')
    await input.press('Enter')
    await expect(panel.getByTestId(`search-row-${paths.needle}`)).toBeVisible({ timeout: 20_000 })
    await expect(panel.locator('.file-row__guide')).toHaveCount(0)

    await input.press('Escape')
    await expect(panel.getByTestId('files-search-bar')).toHaveCount(0)
    await expect(row(panel, paths.leaf)).toBeVisible()
    expect(await panel.locator('.file-row__guide').count()).toBeGreaterThan(0)
    expect(await row(panel, paths.project).locator('.file-row__guide').count()).toBe(1)
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('引导线在三档尺寸与深浅主题下保持对齐，虚拟步进与实际行高一致', async () => {
  test.setTimeout(180_000)
  const home = await mkdtemp(join(tmpdir(), 'cmdpower-tree-guides-size-home-'))
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-tree-guides-size-data-'))
  let app: ElectronApplication | undefined
  try {
    const paths = await seedNestedProject(home)
    const launched = await launchReady(home, userData, {})
    app = launched.app
    const { page, panel } = launched
    await expect(row(panel, paths.project)).toBeVisible({ timeout: 20_000 })
    await row(panel, paths.project).click()
    await expect(row(panel, paths.src)).toBeVisible({ timeout: 10_000 })
    await row(panel, paths.src).click()
    await expect(row(panel, paths.nested)).toBeVisible({ timeout: 10_000 })
    await row(panel, paths.nested).click()
    await expect(row(panel, paths.leaf)).toBeVisible({ timeout: 10_000 })

    await expectTierGeometry(panel, paths, 'small', 'dark')

    await page.getByRole('button', { name: '设置' }).click()
    const dialog = page.getByRole('dialog', { name: '设置' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('tab', { name: '外观' }).click()
    const slider = dialog.getByRole('slider', { name: '尺寸大小' })
    await expect(slider).toHaveValue('0')
    await slider.focus()
    await page.keyboard.press('ArrowRight')
    await expect(page.locator('html')).toHaveAttribute('data-ui-size', 'medium')
    await expectTierGeometry(panel, paths, 'medium', 'dark')

    await chooseOption(page, dialog.getByLabel('应用主题'), '浅色')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expectTierGeometry(panel, paths, 'medium', 'light')

    await slider.focus()
    await page.keyboard.press('End')
    await expect(page.locator('html')).toHaveAttribute('data-ui-size', 'large')
    await expectTierGeometry(panel, paths, 'large', 'light')

    await chooseOption(page, dialog.getByLabel('应用主题'), '深色')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expectTierGeometry(panel, paths, 'large', 'dark')
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('父目录行滚出视口后，可见后代仍保留它的整高引导线', async () => {
  test.setTimeout(180_000)
  const home = await mkdtemp(join(tmpdir(), 'cmdpower-tree-guides-scroll-home-'))
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-tree-guides-scroll-data-'))
  let app: ElectronApplication | undefined
  try {
    const project = join(home, 'project')
    const src = join(project, 'src')
    await mkdir(src, { recursive: true })
    for (let index = 0; index < 60; index += 1) {
      await writeFile(join(src, `file-${String(index).padStart(2, '0')}.txt`), `${index}\n`, 'utf8')
    }
    await writeFile(join(home, 'z-top.txt'), 'top\n', 'utf8')
    const launched = await launchReady(home, userData, {})
    app = launched.app
    const { panel } = launched
    await expect(row(panel, project)).toBeVisible({ timeout: 20_000 })
    await row(panel, project).click()
    await expect(row(panel, src)).toBeVisible({ timeout: 10_000 })
    await row(panel, src).click()
    const target = join(src, 'file-40.txt')
    await expect(row(panel, join(src, 'file-00.txt'))).toBeVisible({ timeout: 10_000 })

    const treeLocator = panel.locator('.file-tree')
    const innerHeight = await treeLocator.locator(':scope > div').evaluate((element) => element.getBoundingClientRect().height)
    expectClose(innerHeight, 63 * GEOMETRY.small.rowHeight, '虚拟内容总高')
    await treeLocator.evaluate((element) => {
      element.scrollTop = 900
    })
    await expect(row(panel, target)).toBeVisible({ timeout: 10_000 })
    expect(await treeLocator.evaluate((element) => element.scrollTop)).toBeGreaterThan(400)
    expect(await row(panel, project).count()).toBe(0)
    expect(await row(panel, src).count()).toBe(0)

    const tree = await measureTree(panel)
    expectRowGeometry(tree, 'small', 'dark', target, 2, false, 'plain')
    for (const level of [0, 1]) {
      const segments = guideSegments(tree, level)
      expect(segments.length).toBeGreaterThan(5)
      for (let index = 1; index < segments.length; index += 1) {
        expectClose(segments[index]!.top, segments[index - 1]!.bottom, `滚动后 L${level} 仍连续`)
      }
    }
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('最后一个直接子项是目录时不提前圆角收尾，父列仍到最后一个可见后代行底', async () => {
  test.setTimeout(180_000)
  const home = await mkdtemp(join(tmpdir(), 'cmdpower-tree-guides-dirs-home-'))
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-tree-guides-dirs-data-'))
  let app: ElectronApplication | undefined
  try {
    const folders = join(home, 'folders')
    const sub = join(folders, 'sub')
    const keep = join(sub, 'keep.txt')
    await mkdir(sub, { recursive: true })
    await writeFile(keep, 'keep\n', 'utf8')
    const launched = await launchReady(home, userData, {})
    app = launched.app
    const { panel } = launched
    await expect(row(panel, folders)).toBeVisible({ timeout: 20_000 })
    await row(panel, folders).click()
    await expect(row(panel, sub)).toBeVisible({ timeout: 10_000 })
    await row(panel, sub).click()
    await expect(row(panel, keep)).toBeVisible({ timeout: 10_000 })

    const tree = await measureTree(panel)
    expectRowsContiguous(tree, 'small')
    expectRowGeometry(tree, 'small', 'dark', folders, 0, true, 'none')
    expectRowGeometry(tree, 'small', 'dark', sub, 1, true, 'none')
    expectRowGeometry(tree, 'small', 'dark', keep, 2, false, 'elbow')
    expect(await panel.locator('.file-row__guide--horizontal').count()).toBe(0)
    const level0 = expectContinuous(tree, 0)
    expectClose(
      level0.at(-1)!.bottom,
      rowBox(tree, keep).bottom,
      'folders 的最后一个直接子项是目录，其父列不提前收尾，仍到 keep.txt 行底',
    )
  } finally {
    await app?.close()
    await rm(userData, { recursive: true, force: true, maxRetries: 3 })
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
})
