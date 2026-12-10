import { describe, expect, it } from 'vitest'
import { contextPath } from '../../src/renderer/src/shell/context-path'

describe('contextPath', () => {
  it('优先取 OSC 7 上报目录', () => {
    expect(contextPath({ cwd: '/var/log', initialCwd: '/home/tester' })).toBe('/var/log')
  })

  it('没有 OSC 7 时降级到会话初始目录', () => {
    expect(contextPath({ initialCwd: 'C:\\Users\\tester' })).toBe('C:\\Users\\tester')
  })

  it('两者都没有时显示 ~：SSH 标签不上报目录也不会空着', () => {
    expect(contextPath({})).toBe('~')
    expect(contextPath(undefined)).toBe('~')
  })

  it('空白串按缺失处理，最终落到 ~ 而不是空白', () => {
    expect(contextPath({ cwd: '   ', initialCwd: '' })).toBe('~')
    expect(contextPath({ cwd: '', initialCwd: '  /tmp ' })).toBe('/tmp')
  })

  it('返回值永远不是 undefined/null 文本', () => {
    const path = contextPath({ cwd: undefined, initialCwd: undefined })
    expect(path).not.toContain('undefined')
    expect(path).not.toContain('null')
    expect(path.trim()).not.toBe('')
  })
})
