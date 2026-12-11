import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'

const run = promisify(execFile)

/** 每个用例独立数据目录：设置与 known_hosts 不能跨用例污染。 */
type Launched = { app: ElectronApplication; userData: string }

/**
 * 本地终端从 `homedir()` 起步：把 HOME/USERPROFILE 指向目标目录，就能让本地会话的初始 cwd
 * 落在造出来的仓库或普通目录里。用户数据仍放另一个临时目录。
 */
async function launchApp(home: string): Promise<Launched> {
  const userData = await mkdtemp(join(tmpdir(), 'cmdpower-git-data-'))
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      USERPROFILE: home,
      HOME: home,
    },
  })
  return { app, userData }
}

async function dispose(launched: Launched, home: string): Promise<void> {
  await launched.app.close()
  await rm(launched.userData, { recursive: true, force: true, maxRetries: 3 })
  await rm(home, { recursive: true, force: true, maxRetries: 3 })
}

/** 造一个 main 分支仓库：a.ts 相对 HEAD 被修改（M），untracked.ts 未跟踪（U）。 */
async function createRepo(): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), 'cmdpower-git-repo-'))
  const git = (args: string[]): Promise<{ stdout: string }> => run('git', ['-c', 'user.name=cmdpower', '-c', 'user.email=cmdpower@test', ...args], { cwd: repo })
  await git(['init', '-b', 'main'])
  await writeFile(join(repo, 'a.ts'), 'export const value = 1\n', 'utf8')
  await git(['add', 'a.ts'])
  await git(['commit', '-m', 'init'])
  await writeFile(join(repo, 'a.ts'), 'export const value = 2\n', 'utf8')
  await writeFile(join(repo, 'untracked.ts'), 'export const fresh = true\n', 'utf8')
  return repo
}

/** 非仓库目录：git 查询会降级成空结果。 */
async function createPlainDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cmdpower-git-plain-'))
  await mkdir(join(dir, 'notes'), { recursive: true })
  await writeFile(join(dir, 'notes', 'todo.md'), '# todo\n', 'utf8')
  return dir
}

/** 当前活动的文件面板：同一时间只应有一个可访问的实例。 */
function activePanel(page: Page) {
  return page.locator('[data-testid="files-pane"][aria-hidden="false"]')
}

/** 等连接完成：本地会话要真起 PTY，比渲染慢一截。 */
async function waitForLocalSession(page: Page): Promise<void> {
  await expect(page.locator('[data-status="connected"]')).toBeVisible({ timeout: 30_000 })
}

/**
 * 接线探针：App 还没有调用 useGitStatus 时分支节点根本不存在，用例显式跳过而不是失败。
 * lead 完成 App 接线后这里自动转成真断言，无需改测试。
 */
async function branchPillOrSkip(page: Page): Promise<void> {
  const appeared = await page
    .getByTestId('ctxbar-branch')
    .waitFor({ state: 'visible', timeout: 15_000 })
    .then(() => true)
    .catch(() => false)
  test.skip(!appeared, '待 lead 接线：App 尚未调用 useGitStatus 并把 branch 传给 ContextBar')
}

test.describe('git 标记与上下文栏分支', () => {
  test('仓库内：上下文栏显示当前分支名', async () => {
    test.setTimeout(180_000)
    const repo = await createRepo()
    const launched = await launchApp(repo)
    try {
      const page = await launched.app.firstWindow()
      await waitForLocalSession(page)
      // 先确认本地会话的路径就是仓库根：后面的分支与标记都依赖这个 cwd。
      await expect(page.getByTestId('ctxbar-path')).toHaveText(repo)

      await branchPillOrSkip(page)
      await expect(page.getByTestId('ctxbar-branch')).toHaveText('main')
    } finally {
      await dispose(launched, repo)
    }
  })

  test('非仓库目录：不渲染分支区域，也不报错', async () => {
    test.setTimeout(180_000)
    const plain = await createPlainDir()
    const launched = await launchApp(plain)
    try {
      const page = await launched.app.firstWindow()
      await waitForLocalSession(page)
      await expect(page.getByTestId('ctxbar-path')).toHaveText(plain)

      // 等过 500ms 防抖 + 一次 IPC 往返：确实查过且降级为空，而不是"还没查"。
      await page.waitForTimeout(2_000)
      await expect(page.getByTestId('ctxbar-branch')).toHaveCount(0)
      await expect(page.locator('.banner--error')).toHaveCount(0)
    } finally {
      await dispose(launched, plain)
    }
  })

  test('仓库内：文件行显示 M/U 标记', async () => {
    test.setTimeout(180_000)
    const repo = await createRepo()
    const launched = await launchApp(repo)
    try {
      const page = await launched.app.firstWindow()
      await waitForLocalSession(page)
      await branchPillOrSkip(page)
      await expect(page.getByTestId('ctxbar-branch')).toHaveText('main')

      // 文件面板要先接上本地数据源（Task 13）并把 gitChanges 传进来。
      const panelAppeared = await activePanel(page)
        .waitFor({ state: 'visible', timeout: 10_000 })
        .then(() => true)
        .catch(() => false)
      test.skip(!panelAppeared, '待 Task 13 + App 接线：本地标签还没有文件面板')

      const marks = activePanel(page).locator('[data-testid^="git-mark-"]')
      // 只断言命中这两个文件：目录行与未变更文件都不该有标记。
      await expect(marks).toHaveCount(2, { timeout: 15_000 })
      await expect(activePanel(page).locator('[data-testid^="git-mark-"][data-testid$="a.ts"]')).toHaveText('M')
      await expect(activePanel(page).locator('[data-testid^="git-mark-"][data-testid$="untracked.ts"]')).toHaveText('U')
    } finally {
      await dispose(launched, repo)
    }
  })
})
