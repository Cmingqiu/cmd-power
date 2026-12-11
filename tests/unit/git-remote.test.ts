import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parsePorcelainZ } from '../../src/main/git/parse'
import { gitStatusOf, remoteGitStatus, shellQuote, type ExecResult } from '../../src/main/git/status'

function fakeSessions(handler: (command: string) => ExecResult | Promise<ExecResult>) {
  const commands: string[] = []
  return {
    commands,
    sessions: {
      exec: async (_sessionId: string, command: string) => {
        commands.push(command)
        return await handler(command)
      },
    },
  }
}

describe('shellQuote', () => {
  it('普通路径按单引号包裹', () => {
    expect(shellQuote('/srv/app')).toBe("'/srv/app'")
  })

  it('单引号被转成命令行安全的拼接形式', () => {
    expect(shellQuote("/srv/it's here")).toBe("'/srv/it'\\''s here'")
  })

  it('命令替换与分号包在单引号里，不再被 shell 解释', () => {
    expect(shellQuote('/tmp/$(rm -rf ~);rm -rf /')).toBe("'/tmp/$(rm -rf ~);rm -rf /'")
  })
})

describe('remoteGitStatus', () => {
  // 不是仓库时 rev-parse 先非零退出，status 根本不会跑；要单独验第二条命令得让 rev-parse 成功。
  const onBranch = (stdout: string, code = 0) => (command: string) =>
    command.includes('rev-parse') ? { code: 0, stdout: 'main\n' } : { code, stdout }

  it('拿到分支与工作区改动', async () => {
    const { sessions } = fakeSessions(onBranch(' M src/a.ts\0?? src/b.ts\0'))

    await expect(remoteGitStatus(sessions, 's1', '/srv/app')).resolves.toEqual({
      branch: 'main',
      changes: { 'src/a.ts': 'M', 'src/b.ts': 'U' },
    })
  })

  it('路径按单引号转义后进入远端命令', async () => {
    const { sessions, commands } = fakeSessions(onBranch(''))

    await remoteGitStatus(sessions, 's1', "/srv/it's here")

    expect(commands).toEqual([
      "git -C '/srv/it'\\''s here' rev-parse --abbrev-ref HEAD",
      "git -C '/srv/it'\\''s here' status --porcelain=v1 -z",
    ])
  })

  it('两个命令都打在同一个会话上', async () => {
    const ids: string[] = []
    const sessions = {
      exec: async (sessionId: string, command: string) => {
        ids.push(sessionId)
        return { code: 0, stdout: command.includes('rev-parse') ? 'main\n' : '' }
      },
    }

    await remoteGitStatus(sessions, 'session-7', '/srv/app')
    expect(ids).toEqual(['session-7', 'session-7'])
  })

  it('非仓库或查询失败时返回空且不抛错', async () => {
    const { sessions } = fakeSessions(() => ({ code: 128, stdout: '' }))

    await expect(remoteGitStatus(sessions, 's1', '/not/a/repo')).resolves.toEqual({ branch: null, changes: null })
  })

  it('status 失败时也不返回半截结果', async () => {
    const { sessions } = fakeSessions(onBranch('', 1))

    await expect(remoteGitStatus(sessions, 's1', '/srv/app')).resolves.toEqual({ branch: null, changes: null })
  })

  it('没有 exec 能力的会话（本地会话 E_NO_EXEC）同样降级为空', async () => {
    const sessions = {
      exec: async () => {
        throw Object.assign(new Error('会话不支持远端执行'), { code: 'E_NO_EXEC' })
      },
    }

    await expect(remoteGitStatus(sessions, 'local-1', '/srv/app')).resolves.toEqual({ branch: null, changes: null })
  })

  it('detached HEAD 不算分支', async () => {
    const { sessions } = fakeSessions((command) =>
      command.includes('rev-parse') ? { code: 0, stdout: 'HEAD\n' } : { code: 0, stdout: '' },
    )

    await expect(remoteGitStatus(sessions, 's1', '/srv/app')).resolves.toEqual({ branch: null, changes: null })
  })
})

describe('parsePorcelainZ（复用 T10 的解析器，这里只验远端输入形状）', () => {
  it('远端 status 输出解析出分支改动所需的标记', () => {
    // 实测（git 2.4x）：重命名的记录是 `R  <新路径>`，下一段才是原路径。
    const raw = ' M src/a.ts\0A  src/b.ts\0 D src/c.ts\0?? src/d.ts\0R  src/new.ts\0src/old.ts\0'
    expect(parsePorcelainZ(raw)).toEqual({
      'src/a.ts': 'M',
      'src/b.ts': 'A',
      'src/c.ts': 'D',
      'src/d.ts': 'U',
      'src/new.ts': 'R',
    })
  })
})

describe('gitStatusOf（IPC 分流）', () => {
  it('远端来源只走会话 exec，不读本机文件系统', async () => {
    const { sessions, commands } = fakeSessions((command) =>
      command.includes('rev-parse') ? { code: 0, stdout: 'main\n' } : { code: 0, stdout: ' M src/a.ts\0' },
    )

    await expect(gitStatusOf(sessions, { source: 'remote', path: '/srv/app', sessionId: 's1' })).resolves.toEqual({
      branch: 'main',
      changes: { 'src/a.ts': 'M' },
    })
    expect(commands.every((command) => command.includes('git -C'))).toBe(true)
  })

  it('本地来源不触碰会话 exec', async () => {
    const { sessions, commands } = fakeSessions(() => {
      throw new Error('本地来源不应调用远端 exec')
    })

    // 临时目录不是仓库：结果为空，但关键在于没有走 exec。
    await expect(gitStatusOf(sessions, { source: 'local', path: await mkdtemp(join(tmpdir(), 'cmdpower-gitof-')) })).resolves.toEqual(
      { branch: null, changes: null },
    )
    expect(commands).toHaveLength(0)
  })
})
