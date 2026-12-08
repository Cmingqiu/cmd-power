import { describe, expect, it } from 'vitest'
import { PathHistory } from '../../src/renderer/src/path-history'

function visit(path: string, isDir = true) {
  return { path, isDir }
}

describe('PathHistory', () => {
  it('记录浏览过的路径并带上使用信息', () => {
    const history = new PathHistory()
    history.record('h1', [visit('/var'), visit('/var/log')], 1000)
    expect(history.forHost('h1')).toEqual([
      { path: '/var', isDir: true, lastUsed: 1000, useCount: 1 },
      { path: '/var/log', isDir: true, lastUsed: 1000, useCount: 1 },
    ])
  })

  it('同一路径再次出现只保留一条并累加频次、刷新时间', () => {
    const history = new PathHistory()
    history.record('h1', [visit('/var', true), visit('/var/log', true)], 1000)
    history.record('h1', [visit('/var', false)], 2000)
    const entries = history.forHost('h1')
    expect(entries).toHaveLength(2)
    expect(entries.find((entry) => entry.path === '/var')).toEqual({
      path: '/var',
      isDir: false,
      lastUsed: 2000,
      useCount: 2,
    })
  })

  it('路径按主机隔离', () => {
    const history = new PathHistory()
    history.record('h1', [visit('/var')], 1000)
    history.record('h2', [visit('/etc')], 1000)
    expect(history.forHost('h1').map((entry) => entry.path)).toEqual(['/var'])
    expect(history.forHost('h2').map((entry) => entry.path)).toEqual(['/etc'])
    expect(history.forHost('missing')).toEqual([])
  })

  it('超过上限时保留最近使用的路径', () => {
    const history = new PathHistory()
    for (let index = 0; index < 250; index += 1) {
      history.record('h1', [visit(`/dir-${index}`)], 1000 + index)
    }
    const entries = history.forHost('h1')
    expect(entries).toHaveLength(200)
    expect(entries.some((entry) => entry.path === '/dir-249')).toBe(true)
    expect(entries.some((entry) => entry.path === '/dir-0')).toBe(false)
  })

  it('清空按主机与全部清空互不影响', () => {
    const history = new PathHistory()
    history.record('h1', [visit('/var')], 1000)
    history.record('h2', [visit('/etc')], 1000)
    history.clearHost('h1')
    expect(history.forHost('h1')).toEqual([])
    expect(history.forHost('h2')).toHaveLength(1)
    history.clear()
    expect(history.forHost('h2')).toEqual([])
  })
})
