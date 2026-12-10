import { homedir } from 'node:os'
import { describe, expect, it } from 'vitest'
import {
  openLocalShell,
  parseLocalShellArgs,
  resolveLocalShell,
  type PtyProcess,
  type PtySpawn,
} from '../../src/main/local/shell'

type FakePty = {
  pty: PtyProcess
  written: (string | Buffer)[]
  resizes: [number, number][]
  kills: number
  emitData: (data: string) => void
  emitExit: (event: { exitCode: number; signal?: number }) => void
}

function createFakePty(pid = 4242): FakePty {
  let dataHandler: ((data: string) => void) | undefined
  let exitHandler: ((event: { exitCode: number; signal?: number }) => void) | undefined
  const fake: FakePty = {
    written: [],
    resizes: [],
    kills: 0,
    emitData: (data) => dataHandler?.(data),
    emitExit: (event) => exitHandler?.(event),
    pty: {
      pid,
      onData: (handler) => {
        dataHandler = handler
        return { dispose: () => (dataHandler = undefined) }
      },
      onExit: (handler) => {
        exitHandler = handler
        return { dispose: () => (exitHandler = undefined) }
      },
      write: (data) => {
        fake.written.push(data)
      },
      resize: (cols, rows) => {
        fake.resizes.push([cols, rows])
      },
      kill: () => {
        fake.kills += 1
      },
    },
  }
  return fake
}

function fakeSpawn(fake: FakePty, calls: { file?: string; args?: string[]; options?: Record<string, unknown> }[] = []): PtySpawn {
  return (file, args, options) => {
    calls.push({ file, args, options })
    return fake.pty
  }
}

describe('parseLocalShellArgs', () => {
  it('空串与纯空白切出空数组', () => {
    expect(parseLocalShellArgs('')).toEqual([])
    expect(parseLocalShellArgs('   ')).toEqual([])
  })

  it('按空白切分并把连续空白当一次分隔', () => {
    expect(parseLocalShellArgs('-NoLogo -NoProfile')).toEqual(['-NoLogo', '-NoProfile'])
    expect(parseLocalShellArgs('  -l   --norc ')).toEqual(['-l', '--norc'])
  })

  it('双引号包裹的参数保留内部空格，引号本身不进结果', () => {
    expect(parseLocalShellArgs('-d "C:\\Program Files\\x" -y')).toEqual(['-d', 'C:\\Program Files\\x', '-y'])
  })

  it('未闭合的引号把剩余内容当成一个参数，不抛错', () => {
    expect(parseLocalShellArgs('a "b c')).toEqual(['a', 'b c'])
  })

  it('成对空引号产生一个空参数', () => {
    expect(parseLocalShellArgs('""')).toEqual([''])
  })
})

describe('resolveLocalShell', () => {
  it('设置里填了 shell 就用它，参数按同样的规则切分', () => {
    const target = resolveLocalShell({
      configured: 'C:\\Program Files\\Git\\bin\\bash.exe',
      configuredArgs: '-l --noprofile',
      platform: 'win32',
      which: () => {
        throw new Error('配置优先时不应探测')
      },
    })
    expect(target.file).toBe('C:\\Program Files\\Git\\bin\\bash.exe')
    expect(target.args).toEqual(['-l', '--noprofile'])
    expect(target.name).toBe('bash')
  })

  it('Windows 下按 pwsh → powershell → cmd 顺序探测，取第一个存在的', () => {
    const probed: string[] = []
    const target = resolveLocalShell({
      configured: '',
      configuredArgs: '',
      platform: 'win32',
      which: (command) => {
        probed.push(command)
        return command === 'powershell.exe' ? 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' : undefined
      },
    })
    expect(probed).toEqual(['pwsh.exe', 'powershell.exe'])
    expect(target.file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    expect(target.name).toBe('powershell')
    expect(target.args).toEqual([])
  })

  it('Windows 下都探测不到时回落到 cmd.exe', () => {
    const target = resolveLocalShell({
      configured: '',
      configuredArgs: '',
      platform: 'win32',
      which: () => undefined,
    })
    expect(target.file).toBe('cmd.exe')
    expect(target.name).toBe('cmd')
  })

  it('非 Windows 用 $SHELL，缺失时回落到 /bin/sh', () => {
    const fromEnv = resolveLocalShell({
      configured: '',
      configuredArgs: '',
      platform: 'linux',
      env: { SHELL: '/bin/zsh' },
    })
    expect(fromEnv.file).toBe('/bin/zsh')
    expect(fromEnv.name).toBe('zsh')

    const fallback = resolveLocalShell({
      configured: '',
      configuredArgs: '',
      platform: 'linux',
      env: {},
    })
    expect(fallback.file).toBe('/bin/sh')
    expect(fallback.name).toBe('sh')
  })

  it('自定义 Windows 路径的显示名去掉目录与 .exe 后缀', () => {
    const target = resolveLocalShell({
      configured: 'D:\\tools\\nu.exe',
      configuredArgs: '',
      platform: 'win32',
    })
    expect(target.name).toBe('nu')
  })
})

describe('openLocalShell', () => {
  it('按解析结果 spawn，工作目录与 TERM 进环境', async () => {
    const fake = createFakePty()
    const calls: { file?: string; args?: string[]; options?: Record<string, unknown> }[] = []
    const shell = await openLocalShell({
      cols: 100,
      rows: 30,
      localShell: 'C:\\fake\\pwsh.exe',
      localShellArgs: '-NoLogo',
      cwd: 'C:\\Users\\tester',
      env: { FOO: 'bar' },
      spawnPty: fakeSpawn(fake, calls),
      onOutput: () => {},
      onEvent: () => {},
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]?.file).toBe('C:\\fake\\pwsh.exe')
    expect(calls[0]?.args).toEqual(['-NoLogo'])
    expect(calls[0]?.options).toMatchObject({
      name: 'xterm-256color',
      cols: 100,
      rows: 30,
      cwd: 'C:\\Users\\tester',
      env: { FOO: 'bar', TERM: 'xterm-256color' },
    })
    expect(shell.cwd).toBe('C:\\Users\\tester')
  })

  it('未指定 cwd 时暴露真正 spawn 的 homedir', async () => {
    const fake = createFakePty()
    const calls: { options?: Record<string, unknown> }[] = []
    const shell = await openLocalShell({
      cols: 80,
      rows: 24,
      spawnPty: fakeSpawn(fake, calls),
      onOutput: () => {},
      onEvent: () => {},
    })

    expect(shell.cwd).toBe(homedir())
    expect(calls[0]?.options?.cwd).toBe(shell.cwd)
  })

  it('pty 输出转成 Buffer 交给 onOutput', async () => {
    const fake = createFakePty()
    const chunks: Buffer[] = []
    await openLocalShell({
      cols: 80,
      rows: 24,
      spawnPty: fakeSpawn(fake),
      onOutput: (chunk) => chunks.push(chunk),
      onEvent: () => {},
    })
    fake.emitData('hello ')
    fake.emitData('世界')
    expect(Buffer.concat(chunks).toString('utf8')).toBe('hello 世界')
  })

  it('write 与 resize 直接落到 pty', async () => {
    const fake = createFakePty()
    const shell = await openLocalShell({
      cols: 80,
      rows: 24,
      spawnPty: fakeSpawn(fake),
      onOutput: () => {},
      onEvent: () => {},
    })
    shell.write(Buffer.from('ls\r'))
    shell.write('pwd\r')
    shell.resize(120, 40)

    expect(fake.written).toHaveLength(2)
    expect(fake.written[0]).toEqual(Buffer.from('ls\r'))
    expect(fake.written[1]).toBe('pwd\r')
    expect(fake.resizes).toEqual([[120, 40]])
  })

  it('close 只 kill 一次，之后标记为已关闭', async () => {
    const fake = createFakePty()
    const shell = await openLocalShell({
      cols: 80,
      rows: 24,
      spawnPty: fakeSpawn(fake),
      onOutput: () => {},
      onEvent: () => {},
    })
    expect(shell.closed).toBe(false)
    shell.close()
    shell.close()
    expect(fake.kills).toBe(1)
    expect(shell.closed).toBe(true)
  })

  it('pty 退出时投递 exit 事件并标记关闭，随后的 close 不再 kill', async () => {
    const fake = createFakePty()
    const events: unknown[] = []
    const shell = await openLocalShell({
      cols: 80,
      rows: 24,
      spawnPty: fakeSpawn(fake),
      onOutput: () => {},
      onEvent: (event) => events.push(event),
    })

    fake.emitExit({ exitCode: 0 })
    expect(events).toEqual([{ type: 'exit', code: 0 }])
    expect(shell.closed).toBe(true)

    shell.close()
    expect(fake.kills).toBe(0)
  })

  it('退出带信号时信号号以字符串上报', async () => {
    const fake = createFakePty()
    const events: unknown[] = []
    await openLocalShell({
      cols: 80,
      rows: 24,
      spawnPty: fakeSpawn(fake),
      onOutput: () => {},
      onEvent: (event) => events.push(event),
    })
    fake.emitExit({ exitCode: 1, signal: 9 })
    expect(events).toEqual([{ type: 'exit', code: 1, signal: '9' }])
  })

  it('spawn 失败时抛出原始错误，交给调用方映射错误码', async () => {
    const spawnPty: PtySpawn = () => {
      throw new Error('File not found: C:\\nope.exe')
    }
    await expect(
      openLocalShell({
        cols: 80,
        rows: 24,
        localShell: 'C:\\nope.exe',
        spawnPty,
        onOutput: () => {},
        onEvent: () => {},
      }),
    ).rejects.toThrow('File not found')
  })

  it('尺寸非法时按至少 1x1 传给 pty', async () => {
    const fake = createFakePty()
    const calls: { options?: Record<string, unknown> }[] = []
    await openLocalShell({
      cols: 0,
      rows: Number.NaN,
      spawnPty: fakeSpawn(fake, calls),
      onOutput: () => {},
      onEvent: () => {},
    })
    expect(calls[0]?.options).toMatchObject({ cols: 1, rows: 24 })
  })
})
