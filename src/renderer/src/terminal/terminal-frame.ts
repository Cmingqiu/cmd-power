import type { Terminal } from '@xterm/xterm'
import type {
  TerminalLineCell,
  TerminalLineFrame,
  TerminalLineRow,
} from '../hints/terminal-line'

const MAX_LOGICAL_ROWS = 1024
const EMPTY_CELL: TerminalLineCell = { chars: '', width: 0, filled: false }
const PAD_CELL: TerminalLineCell = { chars: ' ', width: 1, filled: false }

/** 读取当前光标所在逻辑行的普通单元格帧；只读 normal buffer，别的情况交给上层隐藏提示。 */
export function readTerminalLineFrame(term: Terminal): TerminalLineFrame | null {
  const buffer = term.buffer.active
  if (buffer.type !== 'normal') return null

  const cursorAbsolute = buffer.baseY + buffer.cursorY
  if (cursorAbsolute < 0 || cursorAbsolute >= buffer.length || buffer.cursorX < 0 || buffer.cursorX > term.cols) {
    return null
  }

  let start = cursorAbsolute
  while (start > 0 && buffer.getLine(start)?.isWrapped === true) start -= 1

  let end = cursorAbsolute
  while (end - start < MAX_LOGICAL_ROWS - 1) {
    const next = buffer.getLine(end + 1)
    if (!next?.isWrapped) break
    end += 1
  }

  const rows: TerminalLineRow[] = []
  for (let y = start; y <= end; y += 1) {
    const line = buffer.getLine(y)
    if (!line) return null
    const cells: TerminalLineCell[] = []
    for (let x = 0; x < term.cols; x += 1) {
      const cell = line.getCell(x)
      if (!cell) {
        cells.push(PAD_CELL)
        continue
      }
      const width = cell.getWidth()
      if (width === 0) {
        cells.push(EMPTY_CELL)
        continue
      }
      const chars = cell.getChars()
      cells.push({
        chars,
        width: width === 2 ? 2 : 1,
        // xterm 的空单元格 code=0/chars=' '；真实输入的空格 code=32，据此区分右侧填充。
        filled: cell.getCode() !== 0 || (chars.length > 0 && chars !== ' '),
      })
    }
    rows.push({ cells, isWrapped: line.isWrapped })
  }

  return {
    kind: 'normal',
    cols: term.cols,
    rows,
    cursorRow: cursorAbsolute - start,
    cursorCol: buffer.cursorX,
  }
}
