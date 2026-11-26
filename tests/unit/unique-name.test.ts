import { describe, expect, it } from 'vitest'
import { uniqueName } from '../../src/main/fs/unique-name'

describe('uniqueName', () => {
  it('无冲突时直接用原名', () => {
    expect(uniqueName('a.txt', new Set())).toBe('a.txt')
  })

  it('同名时插入序号并保留扩展名', () => {
    expect(uniqueName('a.txt', new Set(['a.txt']))).toBe('a-1.txt')
    expect(uniqueName('a.txt', new Set(['a.txt', 'a-1.txt']))).toBe('a-2.txt')
  })

  it('没有扩展名的文件也能处理', () => {
    expect(uniqueName('README', new Set(['README']))).toBe('README-1')
  })

  it('隐藏文件不把点当扩展名分隔符', () => {
    expect(uniqueName('.env', new Set(['.env']))).toBe('.env-1')
  })

  it('多段扩展名只保留最后一段', () => {
    expect(uniqueName('archive.tar.gz', new Set(['archive.tar.gz']))).toBe('archive.tar-1.gz')
  })
})
