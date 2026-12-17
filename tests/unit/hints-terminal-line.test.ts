import { describe, expect, it } from 'vitest'
import {
  captureInputAnchor,
  readInputLine,
  type TerminalLineCell,
  type TerminalLineFrame,
  type TerminalLineRow,
} from '../../src/renderer/src/hints/terminal-line'

const EMPTY: TerminalLineCell = { chars: '', width: 0, filled: false }
const PAD: TerminalLineCell = { chars: ' ', width: 1, filled: false }

function widthOf(char: string): 1 | 2 {
  return /[中😀]/u.test(char) ? 2 : 1
}

/** 按字符宽度铺一行；空格是真实输入，末尾剩余格是未填充的终端空白。 */
function cells(text: string, cols: number): TerminalLineCell[] {
  const out: TerminalLineCell[] = []
  for (const char of text) {
    const width = widthOf(char)
    out.push({ chars: char, width, filled: true })
    if (width === 2) out.push(EMPTY)
  }
  if (out.length > cols) throw new Error(`row overflows ${cols} columns: ${text}`)
  while (out.length < cols) out.push(PAD)
  return out
}

function row(text: string, cols: number, isWrapped = false): TerminalLineRow {
  return { cells: cells(text, cols), isWrapped }
}

function frame(rows: TerminalLineRow[], cols: number, cursorRow: number, cursorCol: number): TerminalLineFrame {
  return { kind: 'normal', cols, rows, cursorRow, cursorCol }
}

describe('captureInputAnchor（当前输入起点）', () => {
  it('从已对齐的行反推提示符结束位置并保留提示符文本', () => {
    const screen = frame([row('$ echo on', 20)], 20, 0, 9)
    expect(captureInputAnchor(screen, 'echo on')).toEqual({ inputStart: 2, prompt: '$ ' })
  })

  it('空提示符上以当前光标位置作为输入起点，供历史翻动前取锚点', () => {
    const screen = frame([row('$ ', 20)], 20, 0, 2)
    expect(captureInputAnchor(screen, '')).toEqual({ inputStart: 2, prompt: '$ ' })
  })

  it('确认行并不在光标前结束时返回 null', () => {
    const screen = frame([row('$ echo on', 20)], 20, 0, 5)
    expect(captureInputAnchor(screen, 'echo on')).toBeNull()
  })

  it('无法确定提示符/输入边界时不猜测', () => {
    const alternate = { ...frame([row('$ echo on', 20)], 20, 0, 9), kind: 'alternate' as const }
    expect(captureInputAnchor(alternate, 'echo on')).toBeNull()
    expect(captureInputAnchor(frame([row('$ echo on', 20)], 20, 0, 9), 'not there')).toBeNull()
  })
})

describe('readInputLine（从终端逻辑行恢复命令）', () => {
  it('读取锚点后的完整输入并判断光标在行尾', () => {
    const anchor = { inputStart: 2, prompt: '$ ' }
    const sign = '$ echo on'
    expect(readInputLine(frame([row(sign, 20)], 20, 0, sign.length), anchor)).toEqual({
      line: 'echo on',
      cursorAtEnd: true,
    })
  })

  it('历史翻回原提示符时读取改写后的整行', () => {
    const anchor = { inputStart: 2, prompt: '$ ' }
    const recalled = '$ deploy prod'
    expect(readInputLine(frame([row(recalled, 24)], 24, 0, recalled.length), anchor)).toEqual({
      line: 'deploy prod',
      cursorAtEnd: true,
    })
  })

  it('光标在行中间时仍返回整行，但 cursorAtEnd 为 false', () => {
    const anchor = { inputStart: 2, prompt: '$ ' }
    const sign = '$ echo on'
    expect(readInputLine(frame([row(sign, 20)], 20, 0, 5), anchor)).toEqual({
      line: 'echo on',
      cursorAtEnd: false,
    })
  })

  it('自动折行时沿 isWrapped 拼接逻辑行，光标在第二行末尾仍算行尾', () => {
    const cols = 8
    const rows = [row('$ echo o', cols), row('ne two', cols, true)]
    const anchor = { inputStart: 2, prompt: '$ ' }
    expect(captureInputAnchor(frame(rows, cols, 1, 6), 'echo one two')).toEqual(anchor)
    expect(readInputLine(frame(rows, cols, 1, 6), anchor)).toEqual({ line: 'echo one two', cursorAtEnd: true })
  })

  it('按单元格宽度处理 CJK 与 emoji，不按 UTF-16 长度算列或者截断字符', () => {
    const sign = '$ 中a😀b'
    const screen = frame([row(sign, 14)], 14, 0, 8)
    const anchor = captureInputAnchor(screen, '中a😀b')
    expect(anchor).toEqual({ inputStart: 2, prompt: '$ ' })
    expect(anchor && readInputLine(screen, anchor)).toEqual({ line: '中a😀b', cursorAtEnd: true })
  })

  it('保留真实输入的空格，但不把屏幕右侧未填充格当成输入', () => {
    const anchor = { inputStart: 2, prompt: '$ ' }
    expect(readInputLine(frame([row('$ git ', 20)], 20, 0, 6), anchor)).toEqual({
      line: 'git ',
      cursorAtEnd: true,
    })
    expect(readInputLine(frame([row('$ git', 20)], 20, 0, 5), anchor)).toEqual({
      line: 'git',
      cursorAtEnd: true,
    })
    expect(readInputLine(frame([row('$ git ', 20)], 20, 0, 5), anchor)).toEqual({
      line: 'git ',
      cursorAtEnd: false,
    })
  })

  it('提示符前缀变化、光标位于起点之前或落在其它逻辑行时无法确认', () => {
    const anchor = { inputStart: 2, prompt: '$ ' }
    expect(readInputLine(frame([row('# echo on', 20)], 20, 0, 9), anchor)).toBeNull()
    expect(readInputLine(frame([row('$ echo on', 20)], 20, 0, 1), anchor)).toBeNull()
    const brokenWrap = frame([row('$ echo on', 20), row('other', 20, false)], 20, 1, 5)
    expect(readInputLine(brokenWrap, anchor)).toBeNull()
  })

  it('非 normal buffer 或没有锚点/行越界时返回 null', () => {
    const anchor = { inputStart: 2, prompt: '$ ' }
    const screen = frame([row('$ echo on', 20)], 20, 0, 9)
    expect(readInputLine({ ...screen, kind: 'alternate' }, anchor)).toBeNull()
    expect(readInputLine(frame([], 20, 0, 0), anchor)).toBeNull()
    expect(readInputLine(screen, { inputStart: 99, prompt: '$ ' })).toBeNull()
    expect(readInputLine(frame([row('$ echo on', 20)], 20, 2, 1), anchor)).toBeNull()
  })
})
