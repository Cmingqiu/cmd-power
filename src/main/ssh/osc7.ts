/**
 * 扫描远端输出里的 OSC 7（当前工作目录）序列。
 *
 * 远端 shell 需要自己启用钩子才会发出，格式为：
 *   ESC ] 7 ; file://<host>/<path> BEL      或   ESC ] 7 ; file://<host>/<path> ESC \
 * 序列可能被拆到多个数据块里（甚至拆在一个 UTF-8 字符中间），
 * 因此这里按字节缓冲，只在序列收全后才解码。
 */
const PREFIX = Buffer.from('\u001b]7;', 'ascii')
const BEL = 0x07
const ESC = 0x1b
const BACKSLASH = 0x5c
const MAX_PENDING = 8192

export type Osc7Scanner = {
  push: (chunk: Buffer | string) => string[]
}

export function createOsc7Scanner(): Osc7Scanner {
  let pending: Buffer = Buffer.alloc(0)

  return {
    push(chunk) {
      const incoming = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      pending = pending.length === 0 ? incoming : Buffer.concat([pending, incoming])

      const paths: string[] = []

      for (;;) {
        const start = pending.indexOf(PREFIX)
        if (start === -1) {
          // 没有起始标记：只保留末尾可能是半个 `ESC ] 7 ;` 的字节。
          pending = pending.subarray(Math.max(0, pending.length - (PREFIX.length - 1)))
          break
        }

        const bodyStart = start + PREFIX.length
        let end = -1
        let terminatorLength = 0

        for (let index = bodyStart; index < pending.length; index += 1) {
          const byte = pending[index]
          if (byte === BEL) {
            end = index
            terminatorLength = 1
            break
          }
          if (byte === ESC && pending[index + 1] === BACKSLASH) {
            end = index
            terminatorLength = 2
            break
          }
        }

        if (end === -1) {
          // 序列还没收完，保留从起始标记开始的全部内容等下一块。
          pending = pending.subarray(start)
          if (pending.length > MAX_PENDING) pending = Buffer.alloc(0)
          break
        }

        const body = pending.subarray(bodyStart, end).toString('utf8')
        const path = extractPath(body)
        if (path) paths.push(path)
        pending = pending.subarray(end + terminatorLength)
      }

      return paths
    },
  }
}

/** body 形如 `file://host/path` 或 `file:///path`，取其中的路径部分。 */
function extractPath(body: string): string | undefined {
  const withoutScheme = body.startsWith('file://') ? body.slice('file://'.length) : body
  // 去掉 host 部分：第一个 `/` 之前是主机名。
  const slash = withoutScheme.indexOf('/')
  if (slash === -1) return undefined
  const rawPath = withoutScheme.slice(slash)
  if (!rawPath.startsWith('/')) return undefined
  return decodePath(rawPath)
}

function decodePath(path: string): string {
  try {
    return decodeURIComponent(path)
  } catch {
    // 非法百分号编码时按原样返回，绝不因为一个坏序列丢掉整个路径。
    return path
  }
}
