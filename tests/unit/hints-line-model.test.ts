import { describe, expect, it } from 'vitest'
import { canShowHints, createEchoState, reduceEcho } from '../../src/renderer/src/hints/line-model'
import type { EchoEvent, EchoState } from '../../src/renderer/src/hints/line-model'

/** 按顺序喂事件，顺带收集过程中提交给历史规则的行。 */
function feed(events: readonly EchoEvent[], from: EchoState = createEchoState()): { state: EchoState; committed: string[] } {
  const committed: string[] = []
  let state = from
  for (const event of events) {
    const transition = reduceEcho(state, event)
    state = transition.state
    if (transition.committed) committed.push(transition.committed.line)
  }
  return { state, committed }
}

describe('reduceEcho（回显对齐）', () => {
  it('初始处于可编辑态且允许提示', () => {
    const state = createEchoState()
    expect(state.mode).toBe('editing')
    expect(state.line).toBe('')
    expect(canShowHints(state)).toBe(true)
  })

  it('发送字符后等待回显，回显一致才计入当前行', () => {
    const waiting = feed([{ t: 'send', text: 'l' }]).state
    expect(waiting.line).toBe('')
    expect(waiting.pending).toBe('l')
    // 还有字符没被回显，行内容不可信，不提示。
    expect(canShowHints(waiting)).toBe(false)

    const aligned = feed([{ t: 'output', text: 'l' }], waiting).state
    expect(aligned.line).toBe('l')
    expect(aligned.pending).toBe('')
    expect(aligned.mode).toBe('editing')
    expect(canShowHints(aligned)).toBe(true)
  })

  it('多字符回显可以跨多块到达', () => {
    const { state } = feed([
      { t: 'send', text: '中文' },
      { t: 'output', text: '中' },
      { t: 'output', text: '文' },
    ])
    expect(state.line).toBe('中文')
    expect(state.pending).toBe('')
    expect(state.mode).toBe('editing')
  })

  it('回显不符立即进入未知态并停止提示', () => {
    const { state } = feed([
      { t: 'send', text: 'a' },
      { t: 'output', text: 'b' },
    ])
    expect(state.mode).toBe('unknown')
    expect(canShowHints(state)).toBe(false)
  })

  it('输出里插入多余内容视为与本行不同步', () => {
    const { state } = feed([
      { t: 'send', text: 'a' },
      { t: 'output', text: 'ab' },
    ])
    expect(state.mode).toBe('unknown')
  })

  it('回显超时进入未知态', () => {
    const { state } = feed([
      { t: 'send', text: 'p' },
      { t: 'timeout' },
    ])
    expect(state.mode).toBe('unknown')
    expect(canShowHints(state)).toBe(false)
  })

  it('发送 Tab 等控制键后进入未知态（远端可能改写整行）', () => {
    const { state } = feed([
      { t: 'send', text: 'git sta' },
      { t: 'output', text: 'git sta' },
      { t: 'control' },
    ])
    expect(state.mode).toBe('unknown')
    expect(canShowHints(state)).toBe(false)
  })

  it('回车提交已对齐的行', () => {
    const { state, committed } = feed([
      { t: 'send', text: 'ls' },
      { t: 'output', text: 'ls' },
      { t: 'enter' },
    ])
    expect(committed).toEqual(['ls'])
    expect(state.mode).toBe('editing')
    expect(state.line).toBe('')
    expect(state.pending).toBe('')
    expect(canShowHints(state)).toBe(true)
  })

  it('回车先于最后几个字符的回显到达时，等回显到齐再提交', () => {
    const { state, committed } = feed([
      { t: 'send', text: 'ls' },
      { t: 'enter' },
      { t: 'output', text: 'l' },
      { t: 'output', text: 's' },
    ])
    expect(committed).toEqual(['ls'])
    expect(state.mode).toBe('editing')
    expect(canShowHints(state)).toBe(true)
  })

  it('行尾回车与远端换行同块到达时也能提交', () => {
    const { committed } = feed([
      { t: 'send', text: 'ls' },
      { t: 'enter' },
      { t: 'output', text: 'ls\r\n$ ' },
    ])
    expect(committed).toEqual(['ls'])
  })

  it('等待回显期间超时则丢弃该行', () => {
    const { state, committed } = feed([
      { t: 'send', text: 'ls' },
      { t: 'enter' },
      { t: 'timeout' },
    ])
    expect(committed).toEqual([])
    expect(state.mode).toBe('editing')
  })

  it('未被回显的输入（密码）不产生可入库行', () => {
    const { state, committed } = feed([
      { t: 'send', text: 'hunter2' },
      { t: 'timeout' },
      { t: 'enter' },
    ])
    expect(committed).toEqual([])
    expect(state.mode).toBe('editing')
    expect(state.line).toBe('')
  })

  it('未知态下回车恢复可编辑态', () => {
    const unknown = feed([
      { t: 'send', text: 'x' },
      { t: 'output', text: 'y' },
    ]).state
    const { state } = feed([{ t: 'enter' }], unknown)
    expect(state.mode).toBe('editing')
    expect(state.line).toBe('')
    expect(state.pending).toBe('')
    expect(canShowHints(state)).toBe(true)
  })

  it('未知态下字符与输出都被忽略，直到回车', () => {
    const unknown = feed([
      { t: 'send', text: 'x' },
      { t: 'output', text: 'y' },
    ]).state
    const afterTyping = feed(
      [
        { t: 'send', text: 'a' },
        { t: 'output', text: 'a' },
        { t: 'timeout' },
      ],
      unknown,
    ).state
    expect(afterTyping.mode).toBe('unknown')
    expect(afterTyping.line).toBe('')
  })

  it('全屏程序挂起后不提示，回车恢复', () => {
    const suspended = feed([
      { t: 'send', text: 'l' },
      { t: 'output', text: 'l' },
      { t: 'suspend' },
    ]).state
    expect(suspended.mode).toBe('unknown')
    expect(canShowHints(suspended)).toBe(false)

    const typed = feed(
      [
        { t: 'send', text: ':wq' },
        { t: 'output', text: '\x1b[?25l' },
      ],
      suspended,
    ).state
    expect(typed.mode).toBe('unknown')

    const restored = feed([{ t: 'enter' }], typed).state
    expect(restored.mode).toBe('editing')
    expect(canShowHints(restored)).toBe(true)
  })

  it('回车后的提示符输出不破坏对齐', () => {
    const { state } = feed([
      { t: 'send', text: 'ls' },
      { t: 'output', text: 'ls' },
      { t: 'enter' },
      { t: 'output', text: '\r\n\x1b[32muser@host\x1b[0m $ ' },
    ])
    expect(state.mode).toBe('editing')
    expect(state.line).toBe('')
    expect(canShowHints(state)).toBe(true)
  })

  it('reset 回到初始态', () => {
    const dirty = feed([
      { t: 'send', text: 'ls' },
      { t: 'output', text: 'ls' },
    ]).state
    const { state } = feed([{ t: 'reset' }], dirty)
    expect(state).toEqual(createEchoState())
  })
})

describe('reduceEcho（退格编辑）', () => {
  it('已对齐时删掉行尾一个 Unicode 码点并保持可编辑态', () => {
    const aligned = feed([
      { t: 'send', text: 'doc' },
      { t: 'output', text: 'doc' },
      { t: 'erase' },
    ]).state
    expect(aligned.mode).toBe('editing')
    expect(aligned.line).toBe('do')
    expect(canShowHints(aligned)).toBe(true)

    const emoji = feed([
      { t: 'send', text: 'a😀' },
      { t: 'output', text: 'a😀' },
      { t: 'erase' },
    ]).state
    expect(emoji.line).toBe('a')
    expect(emoji.mode).toBe('editing')
  })

  it('空行退格不改变已对齐状态', () => {
    const { state } = feed([{ t: 'erase' }])
    expect(state).toEqual(createEchoState())
    expect(canShowHints(state)).toBe(true)
  })

  it('存在未回显字符时退格进入未知态', () => {
    const pending = feed([
      { t: 'send', text: 'do' },
      { t: 'output', text: 'do' },
      { t: 'send', text: 'c' },
      { t: 'erase' },
    ]).state
    expect(pending.mode).toBe('unknown')
    expect(canShowHints(pending)).toBe(false)
  })

  it('回车等待回显时退格进入未知态', () => {
    const { state } = feed([
      { t: 'send', text: 'ls' },
      { t: 'enter' },
      { t: 'erase' },
    ])
    expect(state.mode).toBe('unknown')
    expect(canShowHints(state)).toBe(false)
  })

  it('未知态下退格保持未知态', () => {
    const unknown = feed([
      { t: 'send', text: 'x' },
      { t: 'output', text: 'y' },
    ]).state
    const { state } = feed([{ t: 'erase' }], unknown)
    expect(state.mode).toBe('unknown')
    expect(state.line).toBe('')
  })

  it('回车提交的是退格后的行', () => {
    const { state, committed } = feed([
      { t: 'send', text: 'doc' },
      { t: 'output', text: 'doc' },
      { t: 'erase' },
      { t: 'enter' },
    ])
    expect(committed).toEqual(['do'])
    expect(state.mode).toBe('editing')
  })
})
