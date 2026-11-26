import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  loadSshConfig,
  parseSshConfig,
  SshConfig,
  type ConfigLoader,
} from '../../src/main/hosts/ssh-config'

function createFakeLoader(files: Record<string, string>, globs: Record<string, string[]> = {}): ConfigLoader {
  return {
    readFile: async (path) => files[path],
    glob: async (pattern) => globs[pattern] ?? [],
  }
}

const SSH_DIR = join(tmpdir(), 'cmdpower-ssh-config-tests', '.ssh')
const CONFIG = join(SSH_DIR, 'config')

async function parse(text: string, extra: Record<string, string> = {}, globs: Record<string, string[]> = {}): Promise<SshConfig> {
  const loader = createFakeLoader({ [CONFIG]: text, ...extra }, globs)
  return new SshConfig(await parseSshConfig(text, CONFIG, loader))
}

describe('~/.ssh/config 解析', () => {
  it('解析基本主机：HostName / User / Port / IdentityFile', async () => {
    const config = await parse(
      [
        'Host web1',
        '  HostName 10.0.0.11',
        '  User deploy',
        '  Port 2222',
        '  IdentityFile ~/.ssh/id_web1',
      ].join('\n'),
    )

    expect(config.hosts()).toEqual([
      {
        alias: 'web1',
        hostName: '10.0.0.11',
        port: 2222,
        user: 'deploy',
        identityFiles: ['~/.ssh/id_web1'],
        hostKeyAlias: undefined,
        sourceFile: CONFIG,
      },
    ])
  })

  it('Host * 只作默认值，不会变成可选主机条目', async () => {
    const config = await parse(
      ['Host web1', '  HostName 10.0.0.11', 'Host *', '  User shared', '  ServerAliveInterval 30'].join('\n'),
    )

    const hosts = config.hosts()
    expect(hosts).toHaveLength(1)
    expect(hosts[0]?.alias).toBe('web1')
    expect(hosts[0]?.user).toBe('shared')
  })

  it('一个 Host 段声明多个名称时展开成多个条目并共享参数', async () => {
    const config = await parse(['Host a b', '  HostName shared.example.com', '  User ops'].join('\n'))

    expect(config.hosts().map((host) => [host.alias, host.hostName, host.user])).toEqual([
      ['a', 'shared.example.com', 'ops'],
      ['b', 'shared.example.com', 'ops'],
    ])
  })

  it('通配模式与 Match 块不生成主机条目', async () => {
    const config = await parse(
      ['Host *.example.com', '  User wild', 'Match host *.internal', '  User internal', 'Host real', '  HostName r.example.com'].join(
        '\n',
      ),
    )

    expect(config.hosts().map((host) => host.alias)).toEqual(['real'])
    // 通配块仍然参与默认值匹配。
    expect(config.hosts()[0]?.user).toBeUndefined()
  })

  it('Match all 作为默认值生效，带条件的 Match 被忽略', async () => {
    const config = await parse(
      ['Match all', '  ServerAliveInterval 15', '  User fallback', 'Match user root', '  Port 2022', 'Host box', '  HostName b.example.com'].join('\n'),
    )

    const box = config.hosts()[0]
    expect(box?.user).toBe('fallback')
    expect(box?.port).toBe(22)
  })

  it('同名键先到先得（OpenSSH 的 first-obtained-wins）', async () => {
    const config = await parse(
      ['Host web1', '  User first', 'Host web*', '  User second'].join('\n'),
    )

    expect(config.hosts()[0]?.user).toBe('first')
  })

  it('否定模式会把主机排除出该段', async () => {
    const config = await parse(
      ['Host web* !web1', '  User wildcard-only', 'Host web1', '  HostName w1.example.com'].join('\n'),
    )

    const web1 = config.hosts().find((host) => host.alias === 'web1')
    expect(web1?.user).toBeUndefined()
  })

  it('IdentityFile 出现多次时全部收集且去重', async () => {
    const config = await parse(
      ['Host web1', '  IdentityFile ~/.ssh/id_1', '  IdentityFile ~/.ssh/id_2', '  IdentityFile ~/.ssh/id_1'].join('\n'),
    )

    expect(config.hosts()[0]?.identityFiles).toEqual(['~/.ssh/id_1', '~/.ssh/id_2'])
  })

  it('引号内的空格、Key=Value 写法与行内注释都能处理', async () => {
    const config = await parse(
      ['Host spaced # 注释', '  HostName=spaced.example.com', '  IdentityFile "C:/keys/my key.pem"'].join('\n'),
    )

    const host = config.hosts()[0]
    expect(host?.alias).toBe('spaced')
    expect(host?.hostName).toBe('spaced.example.com')
    expect(host?.identityFiles).toEqual(['C:/keys/my key.pem'])
  })

  it('Include 在出现位置就地展开，顺序影响先到先得', async () => {
    const included = join(SSH_DIR, 'conf.d', 'work')
    const config = await parse(
      ['Host web1', '  User main-config', 'Include conf.d/work'].join('\n'),
      { [included]: 'Host web1\n  HostName included.example.com\nHost other\n  HostName o.example.com\n' },
    )

    const hosts = config.hosts()
    expect(hosts.map((host) => host.alias)).toEqual(['web1', 'other'])
    // 主配置里的 User 先出现，因此在 web1 上生效；HostName 来自被包含文件。
    expect(hosts[0]?.user).toBe('main-config')
    expect(hosts[0]?.hostName).toBe('included.example.com')
  })

  it('Include 支持 glob，缺失的文件被静默忽略', async () => {
    const first = join(dirname(CONFIG), 'conf.d', 'a')
    const second = join(dirname(CONFIG), 'conf.d', 'b')
    const pattern = join(dirname(CONFIG), 'conf.d', '*')
    const config = await parse(
      ['Include conf.d/*', 'Include missing-file'].join('\n'),
      { [first]: 'Host a\n', [second]: 'Host b\n' },
      { [pattern]: [first, second] },
    )

    expect(config.hosts().map((host) => host.alias)).toEqual(['a', 'b'])
  })

  it('解析 HostKeyAlias', async () => {
    const config = await parse(['Host alias1', '  HostKeyAlias real-alias'].join('\n'))
    expect(config.hosts()[0]?.hostKeyAlias).toBe('real-alias')
  })

  it('配置文件不存在时返回空配置', async () => {
    const loader = createFakeLoader({})
    const config = await loadSshConfig('/nope/config', loader)
    expect(config.hosts()).toEqual([])
  })
})
