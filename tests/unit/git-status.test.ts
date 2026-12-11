import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { localGitStatus } from '../../src/main/git/status'

/** 没有 git 的机器上跳过整组用例而不是判失败：面板在 git 缺失时本就隐藏全部标记。 */
function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

const describeIfGit = hasGit() ? describe : describe.skip
const dirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cmdpower-git-'))
  dirs.push(dir)
  return dir
}

/** 固定身份与分支名，避免依赖本机的 user.name / init.defaultBranch。 */
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'cmdpower',
      GIT_AUTHOR_EMAIL: 'cmdpower@example.com',
      GIT_COMMITTER_NAME: 'cmdpower',
      GIT_COMMITTER_EMAIL: 'cmdpower@example.com',
    },
  })
}

function commitAll(root: string, message: string): void {
  git(root, 'add', '--all')
  git(root, '-c', 'commit.gpgsign=false', 'commit', '-m', message)
}

/** 建一个已提交 src/a.ts 的仓库。 */
async function makeRepo(): Promise<string> {
  const root = await tempDir()
  git(root, 'init', '--initial-branch=main')
  await mkdir(join(root, 'src'))
  await writeFile(join(root, 'src', 'a.ts'), 'one\n')
  commitAll(root, 'init')
  return root
}

/** Windows 上刚退出 git 进程时目录仍可能被短暂占用，rmdir 会 EBUSY，重试即可。 */
async function removeDir(dir: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await rm(dir, { recursive: true, force: true })
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

afterEach(async () => {
  // 缓存是模块级的：清空目录不影响缓存，但不同用例用不同临时目录，键自然不同。
  await Promise.all(dirs.splice(0).map(removeDir))
})

describeIfGit('localGitStatus', () => {
  it('一次查询同时带出 M/A/D/U/R', async () => {
    const root = await makeRepo()
    await writeFile(join(root, 'src', 'gone.ts'), 'bye\n')
    await writeFile(join(root, 'src', 'old-name.ts'), 'move\n')
    commitAll(root, 'seed')
    await rm(join(root, 'src', 'gone.ts'))
    await writeFile(join(root, 'src', 'staged.ts'), 'x\n')
    git(root, 'add', join('src', 'staged.ts'))
    await writeFile(join(root, 'src', 'untracked.ts'), 'x\n')
    await writeFile(join(root, 'src', 'a.ts'), 'modified\n')
    git(root, 'mv', join('src', 'old-name.ts'), join('src', 'new-name.ts'))

    const status = await localGitStatus(root)

    expect(status.branch).toBe('main')
    expect(status.changes).toEqual({
      'src/a.ts': 'M',
      'src/gone.ts': 'D',
      'src/staged.ts': 'A',
      'src/untracked.ts': 'U',
      'src/new-name.ts': 'R',
    })
  })

  it('暂存的新文件记 A', async () => {
    const root = await makeRepo()
    await writeFile(join(root, 'src', 'added.ts'), 'x\n')
    git(root, 'add', join('src', 'added.ts'))

    expect((await localGitStatus(root)).changes).toEqual({ 'src/added.ts': 'A' })
  })

  it('把已提交文件改名后记 R，取改名后的目标路径', async () => {
    const root = await makeRepo()
    git(root, 'mv', join('src', 'a.ts'), join('src', 'renamed.ts'))

    expect((await localGitStatus(root)).changes).toEqual({ 'src/renamed.ts': 'R' })
  })

  it('干净仓库返回分支与空变更表', async () => {
    const root = await makeRepo()

    expect(await localGitStatus(root)).toEqual({ branch: 'main', changes: {} })
  })

  it('非仓库返回空且不抛错', async () => {
    // 非仓库必须静默降级：面板靠 changes === null 决定整块隐藏。
    expect(await localGitStatus(await tempDir())).toEqual({ branch: null, changes: null })
  })

  it('仓库子目录的键相对传入路径（面板根），不是相对仓库根', async () => {
    const root = await makeRepo()
    await writeFile(join(root, 'src', 'b.ts'), 'x\n')
    git(root, 'add', '.')

    // 面板在 src 下时，树里的条目就是 b.ts；键必须与面板根对齐，否则标记永远对不上。
    expect(await localGitStatus(join(root, 'src'))).toEqual({ branch: 'main', changes: { 'b.ts': 'A' } })
  })

  it('面板根比仓库根深时，面板之外的变更被丢弃', async () => {
    const root = await makeRepo()
    await writeFile(join(root, 'top.txt'), 'x\n')
    await writeFile(join(root, 'src', 'b.ts'), 'x\n')

    expect(await localGitStatus(join(root, 'src'))).toEqual({ branch: 'main', changes: { 'b.ts': 'U' } })
  })

  it('不存在的路径返回空且不抛错', async () => {
    expect(await localGitStatus(join(tmpdir(), 'cmdpower-git-missing-dir'))).toEqual({
      branch: null,
      changes: null,
    })
  })

  it('5s 内的重复查询命中缓存，目录改动不会立刻反映', async () => {
    const root = await makeRepo()
    expect(await localGitStatus(root)).toEqual({ branch: 'main', changes: {} })

    await writeFile(join(root, 'later.ts'), 'x\n')

    // 缓存窗口是刻意保留的：渲染层切目录/刷新会更频繁地触发查询。
    expect(await localGitStatus(root)).toEqual({ branch: 'main', changes: {} })
  })

  it('缓存按路径区分，不同目录互不影响', async () => {
    const repo = await makeRepo()
    const plain = await tempDir()

    expect(await localGitStatus(repo)).toEqual({ branch: 'main', changes: {} })
    expect(await localGitStatus(plain)).toEqual({ branch: null, changes: null })
  })
})
