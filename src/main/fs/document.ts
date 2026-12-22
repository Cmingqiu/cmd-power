import type { FileDocumentDto, ImageDocumentMime, TextFileFormat } from '../../shared/ipc'

/** 文本按 UTF-8 字节计；图片只读，允许更大的传输预算。 */
export const TEXT_DOCUMENT_LIMIT = 1024 * 1024
export const FILE_DOCUMENT_LIMIT = 10 * 1024 * 1024

export type FileDocumentErrorCode =
  | 'E_DOCUMENT_UNSUPPORTED'
  | 'E_DOCUMENT_TOO_LARGE'
  | 'E_DOCUMENT_NOT_REGULAR'
  | 'E_DOCUMENT_NOT_TEXT'

const DOCUMENT_ERROR_TEXT: Record<FileDocumentErrorCode, string> = {
  E_DOCUMENT_UNSUPPORTED: '暂不支持预览此文件：仅支持 UTF-8 文本和常见光栅图片',
  E_DOCUMENT_TOO_LARGE: '文件过大，无法预览：文本最多 1 MiB，图片最多 10 MiB',
  E_DOCUMENT_NOT_REGULAR: '只能打开普通文件',
  E_DOCUMENT_NOT_TEXT: '文本不能包含空字符',
}

export class FileDocumentError extends Error {
  constructor(readonly code: FileDocumentErrorCode) {
    super(DOCUMENT_ERROR_TEXT[code])
    this.name = 'FileDocumentError'
  }
}

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false
  return signature.every((value, index) => bytes[offset + index] === value)
}

/** 只按真实字节识别受支持的图片，扩展名不参与判定。 */
function imageMimeOf(bytes: Uint8Array): ImageDocumentMime | undefined {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWith(bytes, [...Buffer.from('GIF87a')]) || startsWith(bytes, [...Buffer.from('GIF89a')])) return 'image/gif'
  if (bytes.length >= 12 && startsWith(bytes, [...Buffer.from('RIFF')]) && startsWith(bytes, [...Buffer.from('WEBP')], 8)) {
    return 'image/webp'
  }
  if (bytes.length >= 54 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const declaredSize = view.getUint32(2, true)
    const pixelOffset = view.getUint32(10, true)
    const dibSize = view.getUint32(14, true)
    const reservedZero = bytes[6] === 0 && bytes[7] === 0 && bytes[8] === 0 && bytes[9] === 0
    const validHeader = [12, 40, 52, 56, 108, 124].includes(dibSize) && pixelOffset >= 14 + dibSize && pixelOffset < bytes.length
    if (reservedZero && validHeader && declaredSize === bytes.length) return 'image/bmp'
  }
  return undefined
}

function count(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0
}

function hasBinaryControls(bytes: Uint8Array): boolean {
  return bytes.some(
    (byte) => byte === 0x7f || (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d),
  )
}

/**
 * 只读预览不返回截断内容：先确认在预算内，再严格解码。
 * 正文在界面统一用 LF，原 BOM 与换行风格留给保存时还原。
 */
export function decodeDocument(bytes: Uint8Array): FileDocumentDto {
  if (bytes.length > FILE_DOCUMENT_LIMIT) throw new FileDocumentError('E_DOCUMENT_TOO_LARGE')
  const mime = imageMimeOf(bytes)
  if (mime) {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return { kind: 'image', mime, data: copy.buffer }
  }
  if (bytes.length > TEXT_DOCUMENT_LIMIT) throw new FileDocumentError('E_DOCUMENT_TOO_LARGE')

  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  const body = bom ? bytes.subarray(3) : bytes
  if (startsWith(body, [...Buffer.from('%PDF-')]) || hasBinaryControls(body)) {
    throw new FileDocumentError('E_DOCUMENT_UNSUPPORTED')
  }

  let decoded: string
  try {
    decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body)
  } catch {
    throw new FileDocumentError('E_DOCUMENT_UNSUPPORTED')
  }

  const crlf = count(decoded, /\r\n/g)
  const lfOnly = count(decoded, /\n/g) - crlf
  const crOnly = count(decoded, /\r/g) - crlf
  const format: TextFileFormat = { bom, eol: crlf > lfOnly + crOnly ? 'crlf' : 'lf' }
  const text = decoded.replace(/\r\n|\r|\n/g, '\n')
  return { kind: 'text', text, format }
}

/** 保存与读取共用同一预算：按原 BOM / 换行风格还原，不格式化正文。 */
export function encodeTextDocument(text: string, format: TextFileFormat): Uint8Array {
  if (text.includes('\0')) throw new FileDocumentError('E_DOCUMENT_NOT_TEXT')
  const normalized = text.replace(/\r\n|\r/g, '\n')
  const body = format.eol === 'crlf' ? normalized.replace(/\n/g, '\r\n') : normalized
  const encoded = Buffer.from(`${format.bom ? '\uFEFF' : ''}${body}`, 'utf8')
  if (encoded.length > TEXT_DOCUMENT_LIMIT) throw new FileDocumentError('E_DOCUMENT_TOO_LARGE')
  return encoded
}
