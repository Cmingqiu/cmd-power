import { describe, expect, it } from 'vitest'
import { cwdChain } from '../../src/renderer/src/follow'

describe('cwdChain', () => {
  it('根目录只返回自身', () => {
    expect(cwdChain('/')).toEqual(['/'])
  })

  it('逐层给出祖先链', () => {
    expect(cwdChain('/var/log')).toEqual(['/', '/var', '/var/log'])
  })

  it('忽略末尾斜杠与重复斜杠', () => {
    expect(cwdChain('/var//log/')).toEqual(['/', '/var', '/var/log'])
  })

  it('非绝对路径不参与跟随', () => {
    expect(cwdChain('relative/path')).toEqual([])
    expect(cwdChain('')).toEqual([])
  })

  it('含空格与中文的路径原样保留', () => {
    expect(cwdChain('/var/my app/数据')).toEqual(['/', '/var', '/var/my app', '/var/my app/数据'])
  })
})
