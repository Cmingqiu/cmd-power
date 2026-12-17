/**
 * 从 xterm 的可见逻辑行还原正在编辑的命令行。
 * 纯逻辑不依赖 Terminal：协调层把 normal buffer 的当前逻辑行拍成普通单元格帧，
 * 这里只根据输入起点锚点和可见提示符前缀做严格校验，任何不一致都返回 null。
 */

export type TerminalLineCell = {
  chars: string
  width: 0 | 1 | 2
  /** xterm 默认空格单元格为 false；用户真正键入的空格与字符为 true。 */
  filled: boolean
}

export type TerminalLineRow = {
  cells: readonly TerminalLineCell[]
  isWrapped: boolean
}

export type TerminalLineFrame = {
  kind: 'normal' | 'alternate'
  cols: number
  rows: readonly TerminalLineRow[]
  cursorRow: number
  cursorCol: number
}

export type InputLineAnchor = {
  /** 从当前逻辑行起点算起的终端列偏移（跨折行时包含整行宽度）。 */
  inputStart: number
  /** 输入起点之前的可见提示符文本，用于确认仍是同一处提示符。 */
  prompt: string
}

export type ObservedInputLine = {
  line: string
  cursorAtEnd: boolean
}

const EMPTY_CELL: TerminalLineCell = { chars: '', width: 0, filled: false }
const PAD_CELL: TerminalLineCell = { chars: ' ', width: 1, filled: false }

type ValidFrame = {
  frame: TerminalLineFrame
  connectedRows: number
  totalCells: number
  cursorLinear: number
}

function validateFrame(frame: TerminalLineFrame): ValidFrame | null {
  if (frame.kind !== 'normal' || !Number.isInteger(frame.cols) || frame.cols <= 0) return null
  if (frame.rows.length === 0) return null
  if (!Number.isInteger(frame.cursorRow) || frame.cursorRow < 0 || frame.cursorRow >= frame.rows.length) return null
  if (!Number.isInteger(frame.cursorCol) || frame.cursorCol < 0 || frame.cursorCol > frame.cols) return null

  // 只把从第 0 行起连续 isWrapped 的行视为同一条逻辑行；游标必须落在这段里。
  let connectedRows = 1
  while (connectedRows < frame.rows.length && frame.rows[connectedRows]?.isWrapped === true) connectedRows += 1
  if (frame.cursorRow >= connectedRows) return null

  return {
    frame,
    connectedRows,
    totalCells: connectedRows * frame.cols,
    cursorLinear: frame.cursorRow * frame.cols + frame.cursorCol,
  }
}

function cellAt(frame: TerminalLineFrame, linear: number): TerminalLineCell {
  if (linear < 0) return EMPTY_CELL
  const row = frame.rows[Math.floor(linear / frame.cols)]
  if (!row) return PAD_CELL
  return row.cells[linear % frame.cols] ?? PAD_CELL
}

function cellWidth(cell: TerminalLineCell): number {
  return cell.width === 2 ? 2 : 1
}

/** 取 [start, end) 的可见文本；保留真实空格，跳过宽字符的占位格和右侧未填充空白。 */
function linearText(frame: TerminalLineFrame, start: number, end: number): string {
  let text = ''
  for (let pos = Math.max(0, start); pos < end; pos += 1) {
    const cell = cellAt(frame, pos)
    if (cell.width === 0) continue
    if (cell.filled) text += cell.chars.length > 0 ? cell.chars : ' '
    else if (pos > start) text += ' '
  }
  return text
}

function contentEnd(valid: ValidFrame, from: number): number {
  let end = from
  for (let pos = from; pos < valid.totalCells; pos += 1) {
    const cell = cellAt(valid.frame, pos)
    if (cell.width === 0 || !cell.filled) continue
    end = pos + cellWidth(cell)
  }
  return end
}

function isCellBoundary(frame: TerminalLineFrame, pos: number): boolean {
  if (pos < 0) return false
  const row = frame.rows[Math.floor(pos / frame.cols)]
  const col = pos % frame.cols
  if (!row) return true
  return (row.cells[col] ?? PAD_CELL).width !== 0
}

export function captureInputAnchor(frame: TerminalLineFrame, alignedLine: string): InputLineAnchor | null {
  const valid = validateFrame(frame)
  if (!valid) return null
  if (valid.cursorLinear !== contentEnd(valid, 0)) return null

  // 当前行已经对齐在光标前结束；取从最靠后的位置开始、恰好等于整行的后缀，前缀就是提示符。
  let inputStart = -1
  for (let pos = 0; pos <= valid.cursorLinear; pos += 1) {
    if (!isCellBoundary(frame, pos)) continue
    if (linearText(frame, pos, valid.cursorLinear) === alignedLine) inputStart = pos
  }
  if (inputStart < 0) return null

  return {
    inputStart,
    prompt: linearText(frame, 0, inputStart),
  }
}

export function readInputLine(frame: TerminalLineFrame, anchor: InputLineAnchor): ObservedInputLine | null {
  const valid = validateFrame(frame)
  if (!valid) return null
  if (!Number.isInteger(anchor.inputStart) || anchor.inputStart < 0 || anchor.inputStart > valid.totalCells) return null
  if (valid.cursorLinear < anchor.inputStart) return null
  if (anchor.inputStart < valid.totalCells && !isCellBoundary(frame, anchor.inputStart)) return null
  if (linearText(frame, 0, anchor.inputStart) !== anchor.prompt) return null

  const end = contentEnd(valid, anchor.inputStart)
  return {
    line: linearText(frame, anchor.inputStart, end),
    cursorAtEnd: valid.cursorLinear === end,
  }
}
