import { describe, expect, it } from 'vitest'
import { createOsc7Scanner } from '../../src/main/ssh/osc7'

const BEL = '\u0007'
const ST = '\u001b\\'

function osc7(path: string, terminator = BEL, host = 'srv'): string {
  return `\u001b]7;file://${host}${path}${terminator}`
}

describe('OSC 7 扫描器', () => {
  it('识别完整序列（BEL 结尾）', () => {
    const scanner = createOsc7Scanner()
    expect(scanner.push(`prompt$ ${osc7('/var/log')}tail`)).toEqual(['/var/log'])
  })

  it('识别 ST 结尾的写法', () => {
    const scanner = createOsc7Scanner()
    expect(scanner.push(osc7('/home/deploy', ST))).toEqual(['/home/deploy'])
  })

  it('序列被拆到多个数据块时仍能拼出路径', () => {
    const scanner = createOsc7Scanner()
    const sequence = osc7('/var/www/html')
    const parts = [sequence.slice(0, 5), sequence.slice(5, 11), sequence.slice(11, 20), sequence.slice(20)]

    const collected: string[] = []
    for (const part of parts) collected.push(...scanner.push(part))

    expect(collected).toEqual(['/var/www/html'])
  })

  it('一个块里出现多个序列时全部返回', () => {
    const scanner = createOsc7Scanner()
    expect(scanner.push(`${osc7('/a')}${osc7('/b/c')}`)).toEqual(['/a', '/b/c'])
  })

  it('百分号编码的路径会被解码', () => {
    const scanner = createOsc7Scanner()
    expect(scanner.push(osc7('/var/my%20app/%E4%B8%AD%E6%96%87'))).toEqual(['/var/my app/中文'])
  })

  it('本地回环形式 file:///path 也能解析', () => {
    const scanner = createOsc7Scanner()
    expect(scanner.push('\u001b]7;file:///tmp/x\u0007')).toEqual(['/tmp/x'])
  })

  it('忽略其它 OSC 序列与普通输出', () => {
    const scanner = createOsc7Scanner()
    const mixed = [
      '\u001b]0;window title\u0007',
      'hello world',
      '\u001b]133;A\u0007',
      '\u001b]7;file://host\u0007',
    ].join('')
    expect(scanner.push(mixed)).toEqual([])
  })

  it('未收完的序列不会泄漏到后续块', () => {
    const scanner = createOsc7Scanner()
    expect(scanner.push('\u001b]7;file://host/var')).toEqual([])
    expect(scanner.push('/log\u0007')).toEqual(['/var/log'])
  })

  it('多字节 UTF-8 字符被拆开时最终仍得到正确路径', () => {
    const scanner = createOsc7Scanner()
    const bytes = Buffer.from(osc7('/数据/目录'), 'utf8')
    const collected: string[] = []
    for (const byte of bytes) collected.push(...scanner.push(Buffer.from([byte])))
    expect(collected).toEqual(['/数据/目录'])
  })
})
