/**
 * 回显对齐状态机：远端把用户键入的字符原样回显，是「此刻处于会回显的行编辑态」唯一可靠的证据。
 * 这里只做纯状态迁移，不碰计时器、不拆 UTF-8 帧：输出由调用方解码成文本后喂进来。
 * 判定一旦不符就降级为未知态（不提示、不入库），最坏结果是没有提示，而不是错误补全。
 */

export type EchoMode = 'editing' | 'unknown'

export type EchoState = {
  mode: EchoMode
  /** 已被远端原样回显的当前输入行。 */
  line: string
  /** 已发送但尚未收到回显的字符；非空时输出必须逐字对上，否则进未知态。 */
  pending: string
  /** 已回车、仍在等最后几个字符的回显确认——回车事件常常先于回显到达。 */
  submitted: boolean
}

export type CommittedLine = {
  line: string
}

export type EchoEvent =
  | { t: 'send'; text: string }
  | { t: 'output'; text: string }
  | { t: 'timeout' }
  | { t: 'enter' }
  /** 行尾退格/删除：远端只删掉最后一个字符并回显擦除序列。 */
  | { t: 'erase' }
  /** 发送 Tab / 方向键等在远端可能改写整行的按键。 */
  | { t: 'control' }
  /** 进入全屏程序或回显被关闭：调用方从终端拿不到回显，只能整体挂起。 */
  | { t: 'suspend' }
  | { t: 'reset' }

export type EchoTransition = {
  state: EchoState
  /** 回车后确认整行都被回显过，才允许交给历史规则。 */
  committed?: CommittedLine
}

export function createEchoState(): EchoState {
  return { mode: 'editing', line: '', pending: '', submitted: false }
}

/**
 * 提示只在「已对齐且没有字符在等回显」时生成：
 * 行里只要有未确认的字符，虚影文本就会基于过期内容，宁可不显示。
 */
export function canShowHints(state: EchoState): boolean {
  return state.mode === 'editing' && !state.submitted && state.pending.length === 0
}

function unknownState(): EchoState {
  return { mode: 'unknown', line: '', pending: '', submitted: false }
}

function send(state: EchoState, text: string): EchoTransition {
  if (state.mode === 'unknown') return { state }
  // 上一行还在等回显时用户已开始敲新行：两边字符混在一起无法区分，直接降级。
  if (state.submitted) return { state: unknownState() }
  return { state: { ...state, pending: state.pending + text } }
}

function output(state: EchoState, text: string): EchoTransition {
  if (state.mode === 'unknown') return { state }
  // 没有待回显字符时，提示符、程序输出都属于正常噪声，不参与比对。
  if (state.pending === '') return { state }

  const pending = state.pending
  if (text.startsWith(pending)) {
    const line = state.line + pending
    if (state.submitted) {
      // 行已在回车时结束，回显到齐即可入库；回车产生的 \r\n 与提示符不再影响判定。
      return { state: createEchoState(), committed: { line } }
    }
    if (text.length > pending.length) {
      // 回显完还有多余内容插进本行，说明本地模型与真实命令行已分叉。
      return { state: unknownState() }
    }
    return { state: { ...state, line, pending: '' } }
  }

  if (pending.startsWith(text)) {
    return { state: { ...state, line: state.line + text, pending: pending.slice(text.length) } }
  }

  // 回车之后已算新行，旧行没对上是旧行自己的事，丢弃即可，不必殃及新行。
  if (state.submitted) return { state: createEchoState() }
  return { state: unknownState() }
}

function timeout(state: EchoState): EchoTransition {
  if (state.pending === '') return { state }
  if (state.submitted) return { state: createEchoState() }
  return { state: unknownState() }
}

/**
 * 退格只在「整行已回显对齐」时按本地乐观删除处理：远端对 DEL 的擦除回显序列因 shell/终端而异，
 * 不解析它们；待回显字符为空时输出会被忽略，本地删掉最后一个码点即可与远端行保持一致。
 * 有未确认字符或已在未知态时不能信任行内容，仍然降级。
 */
function erase(state: EchoState): EchoTransition {
  if (state.mode !== 'editing') return { state }
  if (state.submitted || state.pending.length > 0) return { state: unknownState() }
  if (state.line.length === 0) return { state }
  const chars = [...state.line]
  chars.pop()
  return { state: { ...state, line: chars.join('') } }
}

function enter(state: EchoState): EchoTransition {
  // 未知态下用户走完一行（例如响应了密码提示），回车就是重新对齐的起点。
  if (state.mode === 'unknown') return { state: createEchoState() }
  if (state.submitted) return { state: createEchoState() }
  if (state.pending === '') {
    return { state: createEchoState(), committed: { line: state.line } }
  }
  // 最后几个字符的回显可能还在路上，先记下「已回车」，等回显到齐再提交。
  return { state: { ...state, submitted: true } }
}

export function reduceEcho(state: EchoState, event: EchoEvent): EchoTransition {
  switch (event.t) {
    case 'send':
      return send(state, event.text)
    case 'output':
      return output(state, event.text)
    case 'timeout':
      return timeout(state)
    case 'enter':
      return enter(state)
    case 'erase':
      return erase(state)
    case 'control':
      return { state: unknownState() }
    case 'suspend':
      return { state: unknownState() }
    case 'reset':
      return { state: createEchoState() }
  }
}
