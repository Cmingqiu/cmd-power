import { describe, expect, it } from 'vitest'
import {
  currentToken,
  isArgumentPosition,
  pathCandidates,
  pathTokenKind,
} from '../../src/renderer/src/hints/path-candidates'
import type { PathEntry } from '../../src/renderer/src/hints/path-candidates'

const dir = (path: string): PathEntry => ({ path, isDir: true })
const file = (path: string): PathEntry => ({ path, isDir: false })

/** 只关心「补全后的整行」是否就是用户会敲出来的那条命令。 */
function completedLines(line: string, cursor: number, entries: readonly PathEntry[], homeDir?: string): string[] {
  return pathCandidates({ line, cursor, entries, homeDir }).map((candidate) => candidate.text)
}

describe('pathTokenKind（只对 / ~ ./ ../ 起首的路径生成候选）', () => {
  it('识别绝对路径与家目录路径', () => {
    expect(pathTokenKind('/var/log')).toBe('absolute')
    expect(pathTokenKind('~')).toBe('home')
    expect(pathTokenKind('~/docs')).toBe('home')
  })

  it('识别相对路径形式', () => {
    expect(pathTokenKind('./src')).toBe('relative')
    expect(pathTokenKind('../lo')).toBe('relative')
  })

  it('普通单词不是路径', () => {
    expect(pathTokenKind('foo')).toBeNull()
    expect(pathTokenKind('~foo')).toBeNull()
    expect(pathTokenKind('a/b')).toBeNull()
    expect(pathTokenKind('')).toBeNull()
  })
})

describe('isArgumentPosition（只在参数位生成路径候选）', () => {
  it('命令名位不生成候选', () => {
    expect(isArgumentPosition('/usr/bin', 8)).toBe(false)
    expect(isArgumentPosition('cd', 2)).toBe(false)
    expect(isArgumentPosition('   cd', 5)).toBe(false)
  })

  it('出现过空白分隔后才是参数位', () => {
    expect(isArgumentPosition('cd /var', 7)).toBe(true)
    expect(isArgumentPosition('cat\tREADME', 10)).toBe(true)
  })
})

describe('currentToken', () => {
  it('取光标前的最后一个 token 与它的起点', () => {
    expect(currentToken('cd /var/lo', 10)).toEqual({ text: '/var/lo', start: 3 })
    expect(currentToken('cd ', 3)).toEqual({ text: '', start: 3 })
    expect(currentToken('cd /var/lo --x', 10)).toEqual({ text: '/var/lo', start: 3 })
  })
})

describe('pathCandidates（匹配与补全文本）', () => {
  it('参数位的绝对路径前缀命中路径历史', () => {
    const candidates = pathCandidates({ line: 'cd /var/lo', cursor: 10, entries: [dir('/var/log')] })
    expect(candidates).toHaveLength(1)
    expect(candidates[0]).toMatchObject({ text: 'cd /var/log/', eraseCount: 0, insertText: 'g/' })
  })

  it('命令名位不生成路径候选', () => {
    expect(completedLines('/var/lo', 7, [dir('/var/log')])).toEqual([])
    expect(completedLines('cd', 2, [dir('/var/log')])).toEqual([])
  })

  it('相对路径不生成候选，不做猜测', () => {
    expect(completedLines('cd ../lo', 9, [dir('/var/log'), dir('/var/local')])).toEqual([])
    expect(completedLines('cd ./lo', 8, [dir('/var/log')])).toEqual([])
  })

  it('不是以 / ~ ./ ../ 起首的 token 不生成候选', () => {
    expect(completedLines('cat README', 10, [dir('/var/log')])).toEqual([])
    expect(completedLines('cd var/lo', 9, [dir('/var/log')])).toEqual([])
  })

  it('目录候选补 /，文件候选不补', () => {
    const candidates = pathCandidates({
      line: 'cat /var/lo',
      cursor: 11,
      entries: [dir('/var/log'), file('/var/log/README')],
    })
    expect(candidates.map((candidate) => candidate.text)).toEqual(['cat /var/log/', 'cat /var/log/README'])
  })

  it('已输入到目录名时补一个 /', () => {
    const candidates = pathCandidates({ line: 'cd /var/log', cursor: 11, entries: [dir('/var/log')] })
    expect(candidates[0]).toMatchObject({ text: 'cd /var/log/', eraseCount: 0, insertText: '/' })
  })

  it('含空格的目录补引号，结果可直接执行', () => {
    const candidates = pathCandidates({ line: 'cd /var/my', cursor: 10, entries: [dir('/var/my app')] })
    expect(candidates).toHaveLength(1)
    expect(candidates[0]?.text).toBe('cd "/var/my app/"')
    // 引号加在 token 起首，已输入的 `/var/my` 只能整段重写。
    expect(candidates[0]?.eraseCount).toBe('/var/my'.length)
    expect(candidates[0]?.insertText).toBe('"/var/my app/"')
  })

  it('含 $、反引号、双引号的路径在双引号内转义', () => {
    expect(completedLines('cd /var/$tm', 12, [dir('/var/$tmp')])).toEqual(['cd "/var/\\$tmp/"'])
    expect(completedLines('cd /var/a"b', 12, [dir('/var/a"b')])).toEqual(['cd "/var/a\\"b/"'])
    expect(completedLines('cd /var/a`b', 12, [dir('/var/a`b')])).toEqual(['cd "/var/a\\`b/"'])
  })

  it('含 ! 的路径改用单引号，避免交互式 shell 的历史展开', () => {
    expect(completedLines('cd /tmp/a!', 10, [dir('/tmp/a!b')])).toEqual(["cd '/tmp/a!b/'"])
    expect(completedLines("cd /tmp/a!'", 11, [dir("/tmp/a!'b")])).toEqual(["cd '/tmp/a!'\\''b/'"])
  })

  it('~ 前缀按远端家目录展开，并保持 ~ 形式输出', () => {
    const candidates = pathCandidates({
      line: 'cd ~/doc',
      cursor: 9,
      entries: [dir('/home/u/docs')],
      homeDir: '/home/u',
    })
    expect(candidates[0]).toMatchObject({ text: 'cd ~/docs/', eraseCount: 0, insertText: 's/' })
  })

  it('没有家目录时不展开 ~，也不猜', () => {
    expect(completedLines('cd ~/doc', 9, [dir('/home/u/docs')])).toEqual([])
  })

  it('家目录之外的路径不参与 ~ 候选', () => {
    expect(completedLines('cd ~/doc', 9, [dir('/opt/docs'), dir('/home/u2/docs')], '/home/u')).toEqual([])
  })

  it('光标不在行尾时保留后缀文本', () => {
    const candidates = pathCandidates({ line: 'cd /var/lo --x', cursor: 10, entries: [dir('/var/log')] })
    expect(candidates[0]?.text).toBe('cd /var/log/ --x')
  })

  it('重复的路径历史只产出一条候选', () => {
    const candidates = pathCandidates({
      line: 'cd /var/lo',
      cursor: 10,
      entries: [dir('/var/log'), dir('/var/log/'), dir('/var/log')],
    })
    expect(candidates).toHaveLength(1)
    expect(candidates[0]?.text).toBe('cd /var/log/')
  })

  it('路径候选带上来源主机的最近使用与频次，供跨来源排序', () => {
    const candidates = pathCandidates({
      line: 'cd /var/lo',
      cursor: 10,
      entries: [{ path: '/var/log', isDir: true, lastUsed: 42, useCount: 3 }],
    })
    expect(candidates[0]).toMatchObject({ lastUsed: 42, useCount: 3 })
  })

  it('没有使用信息时按「0 次最近使用、1 次频次」处理', () => {
    const candidates = pathCandidates({ line: 'cd /var/lo', cursor: 10, entries: [dir('/var/log')] })
    expect(candidates[0]).toMatchObject({ lastUsed: 0, useCount: 1 })
  })

  it('重复路径条目只保留最近使用的那条', () => {
    const candidates = pathCandidates({
      line: 'cd /var/lo',
      cursor: 10,
      entries: [
        { path: '/var/log', isDir: true, lastUsed: 10, useCount: 1 },
        { path: '/var/log/', isDir: true, lastUsed: 99, useCount: 5 },
      ],
    })
    expect(candidates).toHaveLength(1)
    expect(candidates[0]).toMatchObject({ lastUsed: 99, useCount: 5 })
  })

  it('路径历史条目末尾的斜杠不影响补全结果', () => {
    expect(completedLines('cd /var/lo', 10, [dir('/var/log/')])).toEqual(['cd /var/log/'])
  })

  it('多条匹配按目标路径短的在前排序，结果稳定', () => {
    const candidates = pathCandidates({
      line: 'cat /var/lo',
      cursor: 11,
      entries: [file('/var/log/README'), dir('/var/log')],
    })
    expect(candidates.map((candidate) => candidate.text)).toEqual(['cat /var/log/', 'cat /var/log/README'])
  })
})
