/**
 * 按键决策纯函数：把「这一下按键要不要拦、拦下后发不发字节」从终端接线里拆出来，便于逐条覆盖 spec 的按键矩阵。
 * 约定：consume=false 表示交回终端正常处理（由终端编码发出）；consume=true 表示终端不得产生字节，
 * 此时只有显式 send 才会到达远端。Tab 抢占是这套规则里最容易造成破坏的一处：只接受唯一候选，
 * 或候选浮层展开时由用户用 ↑↓ 显式高亮的那一项；Enter 永不接受候选。
 */

export type AcceptKey = 'tab' | 'right-arrow' | 'ctrl-space' | 'off'

export type KeyEvent = {
  key: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}

export type HintKeyState = {
  /** 提示总开关：关闭时所有按键原样交给终端，提示层完全不介入。 */
  hintsEnabled: boolean
  /** 候选数量：0 无候选、1 唯一候选（可本地接受）、>1 多候选（只允许展开列表）。 */
  candidateCount: number
  /** 候选列表是否展开。 */
  listVisible: boolean
  /** 光标是否在当前输入行末尾。 */
  cursorAtEnd: boolean
  /** 当前输入行是否非空。 */
  lineNonEmpty: boolean
  acceptKey: AcceptKey
}

export type KeyAction = {
  consume: boolean
  send?: Uint8Array | string
  acceptHint?: boolean
}

const PASS_THROUGH: KeyAction = { consume: false }

function hasModifier(event: KeyEvent): boolean {
  return event.ctrlKey || event.altKey || event.metaKey || event.shiftKey
}

function isAcceptKeyEvent(acceptKey: AcceptKey, event: KeyEvent): boolean {
  switch (acceptKey) {
    case 'off':
      return false
    case 'tab':
      // Shift+Tab 是反补全，Ctrl+Tab 要留给标签切换，都按普通按键透传。
      return event.key === 'Tab' && !hasModifier(event)
    case 'right-arrow':
      return event.key === 'ArrowRight' && !hasModifier(event)
    case 'ctrl-space':
      // Ctrl+Space 没有可打印含义，浏览器里 key 是 ' '（个别平台报 'Space'）。
      return (event.key === ' ' || event.key === 'Space') && event.ctrlKey && !event.altKey && !event.metaKey
  }
}

/**
 * 浮层展开时 Tab 是固定的「接受」键（spec 与底部图例都这么写），不论 acceptKey 配成哪种接受键；
 * 只有 acceptKey='off' 的「只提示不补全」除外——此时 Tab 透传给 shell，鼠标点击仍可显式接受。
 */
function isListTabAccept(state: HintKeyState, event: KeyEvent): boolean {
  return state.listVisible && state.acceptKey !== 'off' && event.key === 'Tab' && !hasModifier(event)
}

export function decideKeyAction(state: HintKeyState, event: KeyEvent): KeyAction {
  if (!state.hintsEnabled) return PASS_THROUGH

  const hintsVisible = state.candidateCount > 0 || state.listVisible

  if (event.key === 'Escape') {
    // 候选可见时 Esc 只关闭候选，不能把 \x1b 漏给远端。
    return hintsVisible ? { consume: true } : PASS_THROUGH
  }

  if (event.key === 'Enter') {
    // Enter 永不隐式接受候选，只原样发送回车；显式给字节，避免拦截后回车被吞掉。
    return hintsVisible ? { consume: true, send: '\r' } : PASS_THROUGH
  }

  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    // 列表展开时方向键用于导航，漏给远端会让 shell 历史跟着翻。
    return state.listVisible ? { consume: true } : PASS_THROUGH
  }

  if (isAcceptKeyEvent(state.acceptKey, event) || isListTabAccept(state, event)) {
    // 接受范围从「唯一候选」严格扩展到「列表展开时的显式高亮项」；多候选但列表未展开仍交给 shell。
    const hasTarget = state.candidateCount === 1 || (state.listVisible && state.candidateCount > 0)
    const canAccept = hasTarget && state.cursorAtEnd && state.lineNonEmpty
    return canAccept ? { consume: true, acceptHint: true } : PASS_THROUGH
  }

  return PASS_THROUGH
}
