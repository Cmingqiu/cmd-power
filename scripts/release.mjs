import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const BUMPS = new Set(['patch', 'minor', 'major'])
const bump = process.argv[2]
const usage = '用法: pnpm release:patch | pnpm release:minor | pnpm release:major'

function fail(message) {
  console.error(`\n✗ ${message}`)
  process.exit(1)
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

function gitRun(...args) {
  execFileSync('git', args, { stdio: 'inherit' })
}

function tagExists(ref) {
  try {
    git('rev-parse', '--quiet', '--verify', ref)
    return true
  } catch {
    return false
  }
}

if (!BUMPS.has(bump ?? '')) fail(usage)
if (git('status', '--porcelain')) fail('工作区有未提交的改动，请先提交或暂存后再发版。')

const branch = git('branch', '--show-current')
if (!branch) fail('当前处于分离头指针状态，请切到要发版的分支。')

let upstream
try {
  upstream = git('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}')
} catch {
  fail(`分支 ${branch} 没有上游分支，请先执行 git push -u origin ${branch}。`)
}
const remote = upstream.slice(0, upstream.indexOf('/'))
const upstreamBranch = upstream.slice(upstream.indexOf('/') + 1)

try {
  git('fetch', remote)
} catch {
  fail(`拉取 ${remote} 失败，请检查网络和远程仓库配置。`)
}
const behind = Number(git('rev-list', '--count', 'HEAD..@{u}'))
if (behind > 0) fail(`本地落后 ${upstream} ${behind} 个提交，请先 git pull --rebase 再发版。`)

const packagePath = fileURLToPath(new URL('../package.json', import.meta.url))
const original = readFileSync(packagePath, 'utf8')
const pkg = JSON.parse(original)
const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(pkg.version)
if (!match) fail(`当前版本 ${pkg.version} 不是 x.y.z 形式，无法自动升级。`)

const [major, minor, patch] = match.slice(1).map(Number)
const next =
  bump === 'major' ? `${major + 1}.0.0` : bump === 'minor' ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`
const tag = `v${next}`

if (tagExists(`refs/tags/${tag}`)) fail(`本地已存在 tag ${tag}。`)
if (git('ls-remote', '--tags', remote, `refs/tags/${tag}`)) fail(`远程已存在 tag ${tag}。`)

console.log(`\n版本: ${pkg.version} → ${next}`)
console.log(`分支: ${branch} → ${upstream}`)
console.log(`流程: 升级版本号 → 提交 → 推送分支 → 打 tag ${tag} → 推送 tag\n`)

// 先推分支再推 tag：分支被拒绝时不会触发发布，tag 只落在已推送的提交上。
try {
  pkg.version = next
  writeFileSync(packagePath, JSON.stringify(pkg, null, 2) + (original.endsWith('\n') ? '\n' : ''))
  gitRun('add', 'package.json')
  gitRun('commit', '-m', `chore(release): ${tag}`)
  gitRun('push', remote, `HEAD:refs/heads/${upstreamBranch}`)
  gitRun('tag', '-a', tag, '-m', tag)
  gitRun('push', remote, tag)
} catch {
  fail(
    `发版中断，本地可能已产生提交或 tag。请用 git status / git tag 检查后手动补齐；远程未收到 tag 时不会触发发布。`,
  )
}

console.log(`\n✓ 已推送 tag ${tag}，CI 将开始构建并发布 GitHub Release。`)
