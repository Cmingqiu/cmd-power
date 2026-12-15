import { describe, expect, it } from 'vitest'
import { decideKeyAction } from '../../src/renderer/src/hints/decide-key'
import type { HintKeyState, KeyAction, KeyEvent } from '../../src/renderer/src/hints/decide-key'

type Pressed = { action: KeyAction; wire: string }

/**
 * 模拟真实接线：consume=false 表示把按键交回终端（由终端编码发出），
 * consume=true 表示拦截，此时只有显式 send 才会产生远端字节。
 * wire 就是 sendSpy 记录到的「远端实际收到的东西」。
 */
function press(state: HintKeyState, event: KeyEvent): Pressed {
  const action = decideKeyAction(state, event)
  let wire = ''
  if (action.send !== undefined) {
    wire = typeof action.send === 'string' ? action.send : new TextDecoder().decode(action.send)
  } else if (!action.consume) {
    wire = xtermBytes(event)
  }
  return { action, wire }
}

/** xterm 对测试涉及的按键的默认字节编码。 */
function xtermBytes(event: KeyEvent): string {
  switch (event.key) {
    case 'Tab':
      return event.shiftKey ? '\x1b[Z' : '\t'
    case 'Escape':
      return '\x1b'
    case 'Enter':
      return '\r'
    case 'ArrowUp':
      return '\x1b[A'
    case 'ArrowDown':
      return '\x1b[B'
    case 'ArrowRight':
      return '\x1b[C'
    case 'ArrowLeft':
      return '\x1b[D'
    case ' ':
      return event.ctrlKey ? '\x00' : ' '
    default:
      return event.key
  }
}

type Modifiers = Partial<Pick<KeyEvent, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>>

function key(text: string, modifiers: Modifiers = {}): KeyEvent {
  return { key: text, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...modifiers }
}

function state(overrides: Partial<HintKeyState> = {}): HintKeyState {
  return {
    hintsEnabled: true,
    candidateCount: 1,
    listVisible: false,
    cursorAtEnd: true,
    lineNonEmpty: true,
    acceptKey: 'tab',
    ...overrides,
  }
}

describe('decideKeyAction（Tab 接受与透传）', () => {
  it('唯一候选、行尾、非空行时 Tab 接受且不向远端发送字节', () => {
    const { action, wire } = press(state(), key('Tab'))
    expect(action).toEqual({ consume: true, acceptHint: true })
    expect(wire).toBe('')
  })

  it('无候选时 Tab 交给远端 shell 补全', () => {
    const { action, wire } = press(state({ candidateCount: 0 }), key('Tab'))
    expect(action).toEqual({ consume: false })
    expect(wire).toBe('\t')
  })

  it('多候选且列表已展开时 Tab 接受当前高亮项，不向远端发送字节', () => {
    const { action, wire } = press(state({ candidateCount: 3, listVisible: true }), key('Tab'))
    expect(action).toEqual({ consume: true, acceptHint: true })
    expect(wire).toBe('')
  })

  it('多候选但列表尚未展开时 Tab 也透传', () => {
    const { wire } = press(state({ candidateCount: 2 }), key('Tab'))
    expect(wire).toBe('\t')
  })

  it('光标不在行尾时 Tab 透传', () => {
    const { action, wire } = press(state({ cursorAtEnd: false }), key('Tab'))
    expect(action.acceptHint).toBeFalsy()
    expect(action.consume).toBe(false)
    expect(wire).toBe('\t')
  })

  it('空行时 Tab 透传', () => {
    const { action, wire } = press(state({ lineNonEmpty: false }), key('Tab'))
    expect(action.acceptHint).toBeFalsy()
    expect(wire).toBe('\t')
  })

  it('Shift+Tab 是反补全，即使唯一候选也透传', () => {
    const { action, wire } = press(state(), key('Tab', { shiftKey: true }))
    expect(action.acceptHint).toBeFalsy()
    expect(wire).toBe('\x1b[Z')
  })

  it('接受键关闭时 Tab 透传但仍可显示提示', () => {
    const { action, wire } = press(state({ acceptKey: 'off' }), key('Tab'))
    expect(action.acceptHint).toBeFalsy()
    expect(action.consume).toBe(false)
    expect(wire).toBe('\t')
  })

  it('列表展开但接受键关闭时 Tab 仍透传，不自动接受', () => {
    const { action, wire } = press(state({ candidateCount: 3, listVisible: true, acceptKey: 'off' }), key('Tab'))
    expect(action.acceptHint).toBeFalsy()
    expect(action.consume).toBe(false)
    expect(wire).toBe('\t')
  })

  it('列表展开时 Shift+Tab / Ctrl+Tab 也不触发接受', () => {
    const shift = press(state({ candidateCount: 3, listVisible: true }), key('Tab', { shiftKey: true }))
    expect(shift.action.acceptHint).toBeFalsy()
    expect(shift.action.consume).toBe(false)
    expect(shift.wire).toBe('\x1b[Z')

    const ctrl = press(state({ candidateCount: 3, listVisible: true }), key('Tab', { ctrlKey: true }))
    expect(ctrl.action.acceptHint).toBeFalsy()
    expect(ctrl.action.consume).toBe(false)
  })
})

describe('decideKeyAction（接受键可配）', () => {
  it('接受键改为右方向键后，右方向键接受而 Tab 透传', () => {
    const right = press(state({ acceptKey: 'right-arrow' }), key('ArrowRight'))
    expect(right.action).toEqual({ consume: true, acceptHint: true })
    expect(right.wire).toBe('')

    const tab = press(state({ acceptKey: 'right-arrow' }), key('Tab'))
    expect(tab.action.acceptHint).toBeFalsy()
    expect(tab.wire).toBe('\t')
  })

  it('接受键改为 Ctrl+Space 后，Ctrl+Space 接受而 Tab 透传', () => {
    const ctrlSpace = press(state({ acceptKey: 'ctrl-space' }), key(' ', { ctrlKey: true }))
    expect(ctrlSpace.action).toEqual({ consume: true, acceptHint: true })
    expect(ctrlSpace.wire).toBe('')

    const tab = press(state({ acceptKey: 'ctrl-space' }), key('Tab'))
    expect(tab.action.acceptHint).toBeFalsy()
    expect(tab.wire).toBe('\t')
  })

  it('列表展开时配置的接受键同样接受当前高亮项', () => {
    const right = press(state({ candidateCount: 3, listVisible: true, acceptKey: 'right-arrow' }), key('ArrowRight'))
    expect(right.action).toEqual({ consume: true, acceptHint: true })
    expect(right.wire).toBe('')

    const ctrlSpace = press(state({ candidateCount: 3, listVisible: true, acceptKey: 'ctrl-space' }), key(' ', { ctrlKey: true }))
    expect(ctrlSpace.action).toEqual({ consume: true, acceptHint: true })
    expect(ctrlSpace.wire).toBe('')
  })

  it('浮层展开时 Tab 固定接受高亮项，即使接受键配成了右方向键或 Ctrl+Space', () => {
    for (const acceptKey of ['right-arrow', 'ctrl-space'] as const) {
      const { action, wire } = press(state({ candidateCount: 3, listVisible: true, acceptKey }), key('Tab'))
      expect(action).toEqual({ consume: true, acceptHint: true })
      expect(wire).toBe('')
    }
    // 非浮层（唯一候选）仍按配置的接受键，Tab 照旧透传。
    const uniqueRight = press(state({ acceptKey: 'right-arrow' }), key('Tab'))
    expect(uniqueRight.action).toEqual({ consume: false })
    expect(uniqueRight.wire).toBe('\t')
  })

  it('带修饰键的接受键不误触发（Ctrl+右方向键是词移动）', () => {
    const { action, wire } = press(state({ acceptKey: 'right-arrow' }), key('ArrowRight', { ctrlKey: true }))
    expect(action.acceptHint).toBeFalsy()
    expect(wire).toBe('\x1b[C')
  })
})

describe('decideKeyAction（Esc / Enter / 方向键）', () => {
  it('候选可见时 Esc 只关闭候选，不发送任何字节', () => {
    const hidden = press(state(), key('Escape'))
    expect(hidden.action).toEqual({ consume: true })
    expect(hidden.wire).toBe('')

    const listed = press(state({ candidateCount: 3, listVisible: true }), key('Escape'))
    expect(listed.action).toEqual({ consume: true })
    expect(listed.wire).toBe('')
  })

  it('没有候选时 Esc 原样交给远端（vim 退出插入模式等）', () => {
    const { action, wire } = press(state({ candidateCount: 0 }), key('Escape'))
    expect(action).toEqual({ consume: false })
    expect(wire).toBe('\x1b')
  })

  it('候选可见时 Enter 原样发送回车，不隐式接受', () => {
    const { action, wire } = press(state(), key('Enter'))
    expect(action.acceptHint).toBeFalsy()
    expect(wire).toBe('\r')
    expect(wire).not.toContain('\t')
  })

  it('候选列表展开时 Enter 仍原样回车、不接受高亮项', () => {
    const { action, wire } = press(state({ candidateCount: 3, listVisible: true }), key('Enter'))
    expect(action.acceptHint).toBeFalsy()
    expect(action).toEqual({ consume: true, send: '\r' })
    expect(wire).toBe('\r')
  })

  it('没有候选时 Enter 正常回车', () => {
    const { action, wire } = press(state({ candidateCount: 0 }), key('Enter'))
    expect(action).toEqual({ consume: false })
    expect(wire).toBe('\r')
  })

  it('候选列表展开时上/下方向键用于导航，不发送字节', () => {
    for (const name of ['ArrowUp', 'ArrowDown']) {
      const { action, wire } = press(state({ candidateCount: 3, listVisible: true }), key(name))
      expect(action).toEqual({ consume: true })
      expect(wire).toBe('')
      expect(wire).not.toContain('\x1b')
    }
  })

  it('候选列表未展开时上/下方向键归远端 shell 历史', () => {
    const down = press(state(), key('ArrowDown'))
    expect(down.action).toEqual({ consume: false })
    expect(down.wire).toBe('\x1b[B')

    const up = press(state({ candidateCount: 0 }), key('ArrowUp'))
    expect(up.wire).toBe('\x1b[A')
  })
})

describe('decideKeyAction（提示关闭与字节泄漏）', () => {
  it('提示总开关关闭时所有按键原样透传', () => {
    const off = state({ hintsEnabled: false })
    expect(press(off, key('Tab')).wire).toBe('\t')
    expect(press(off, key('Escape')).wire).toBe('\x1b')
    expect(press(off, key('ArrowDown')).wire).toBe('\x1b[B')
    expect(press(off, key('Enter')).wire).toBe('\r')
  })

  it('接受、取消与导航路径都不向远端泄漏 \\t / \\x1b', () => {
    const cases: Array<[HintKeyState, KeyEvent]> = [
      [state(), key('Tab')],
      [state(), key('Escape')],
      [state(), key('Enter')],
      [state({ acceptKey: 'right-arrow' }), key('ArrowRight')],
      [state({ acceptKey: 'ctrl-space' }), key(' ', { ctrlKey: true })],
      [state({ candidateCount: 3, listVisible: true }), key('ArrowUp')],
      [state({ candidateCount: 3, listVisible: true }), key('ArrowDown')],
      [state({ candidateCount: 3, listVisible: true }), key('Escape')],
      [state({ candidateCount: 3, listVisible: true }), key('Tab')],
    ]
    for (const [hintState, event] of cases) {
      const { wire } = press(hintState, event)
      expect(wire).not.toContain('\t')
      expect(wire).not.toContain('\x1b')
    }
  })
})
