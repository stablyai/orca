// Compact QR matrix renderers: terminal half-blocks, SVG path, and 1-bit grayscale PNG.

import type { QrMatrix } from './qr-matrix'

const ANSI_BG_WHITE_FG_BLACK = '\x1b[47m\x1b[30m'
const ANSI_FG_WHITE = '\x1b[37m'
const ANSI_FG_BLACK = '\x1b[30m'
const ANSI_RESET = '\x1b[0m'

function terminalPixel(modules: Uint8Array, size: number, x: number, y: number): number {
  const limit = size + 1
  if (x >= limit || y >= limit || x < -1 || y < -1) {
    return 0
  }
  if (x >= size || y >= size || x < 0 || y < 0) {
    return 1
  }
  return modules[y * size + x] === 1 ? 2 : 1
}

function terminalCell(top: number, bottom: number): string {
  switch (top * 3 + bottom) {
    case 0:
      return `${ANSI_RESET} ${ANSI_BG_WHITE_FG_BLACK}`
    case 1:
      return `${ANSI_RESET}${ANSI_FG_WHITE}▄${ANSI_BG_WHITE_FG_BLACK}`
    case 2:
      return `${ANSI_RESET}${ANSI_FG_BLACK}▄${ANSI_BG_WHITE_FG_BLACK}`
    case 3:
      return `${ANSI_RESET}${ANSI_FG_WHITE}▀${ANSI_BG_WHITE_FG_BLACK}`
    case 4:
      return ' '
    case 5:
      return '▄'
    case 6:
      return `${ANSI_RESET}${ANSI_FG_BLACK}▀${ANSI_BG_WHITE_FG_BLACK}`
    case 7:
      return '▀'
    default:
      return '█'
  }
}

/** Compact ANSI half-block QR string matching `qrcode` `{ type: 'terminal', small: true }`. */
export function renderQrTerminalSmall(matrix: QrMatrix): string {
  const { size, modules } = matrix
  const newLine = `${ANSI_RESET}\n${ANSI_BG_WHITE_FG_BLACK}`
  const parts: string[] = [ANSI_BG_WHITE_FG_BLACK]
  for (let y = -1; y < size + 1; y += 2) {
    let line = ''
    for (let x = -1; x <= size; x++) {
      const top = terminalPixel(modules, size, x, y)
      const bottom = terminalPixel(modules, size, x, y + 1)
      line += terminalCell(top, bottom)
    }
    parts.push(line, newLine)
  }
  parts.push(ANSI_RESET)
  return parts.join('')
}

/** Merged horizontal-run SVG `<path>` for crisp module-unit rendering inside `viewBox="0 0 N N"`. */
export function buildQrSvgPath(matrix: QrMatrix): string {
  const { size, modules } = matrix
  const commands: string[] = []
  for (let row = 0; row < size; row++) {
    const rowOff = row * size
    let col = 0
    while (col < size) {
      if (modules[rowOff + col] === 1) {
        const start = col
        col++
        while (col < size && modules[rowOff + col] === 1) {
          col++
        }
        const run = col - start
        commands.push(`M${start} ${row}h${run}v1h-${run}z`)
      } else {
        col++
      }
    }
  }
  return commands.join('')
}

export type QrImageOptions = {
  margin?: number
  scale?: number
  width?: number
}

export function resolveQrImageGeometry(
  matrixSize: number,
  options: QrImageOptions
): { margin: number; scale: number; pixelSize: number } {
  const margin =
    typeof options.margin === 'number' && Number.isFinite(options.margin) && options.margin >= 0
      ? Math.floor(options.margin)
      : 4
  const quietModules = matrixSize + margin * 2
  const width =
    typeof options.width === 'number' && Number.isFinite(options.width) && options.width >= 21
      ? Math.floor(options.width)
      : 0
  if (width >= quietModules) {
    return { margin, scale: width / quietModules, pixelSize: width }
  }
  const fallbackScale =
    typeof options.scale === 'number' && Number.isFinite(options.scale) && options.scale >= 1
      ? options.scale
      : 4
  const pixelSize = Math.max(quietModules, Math.floor(quietModules * fallbackScale))
  return { margin, scale: pixelSize / quietModules, pixelSize }
}

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
const IEND_CHUNK = new Uint8Array([0, 0, 0, 0, 73, 69, 78, 68, 0xae, 0x42, 0x60, 0x82])

let crcTable: Uint32Array | null = null

function getCrcTable(): Uint32Array {
  if (crcTable !== null) {
    return crcTable
  }
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  crcTable = table
  return table
}

function writeU32BE(out: Uint8Array, offset: number, value: number): void {
  out[offset] = (value >>> 24) & 0xff
  out[offset + 1] = (value >>> 16) & 0xff
  out[offset + 2] = (value >>> 8) & 0xff
  out[offset + 3] = value & 0xff
}

function crc32Range(bytes: Uint8Array, start: number, end: number): number {
  const table = getCrcTable()
  let crc = 0xffffffff
  for (let i = start; i < end; i++) {
    crc = table[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** RFC 1950 + RFC 1951 stored-block zlib stream for 1-bit grayscale PNGs. */
function zlibStored(raw: Uint8Array): Uint8Array {
  const maxBlock = 65535
  const numBlocks = Math.max(1, Math.ceil(raw.length / maxBlock))
  const out = new Uint8Array(2 + numBlocks * 5 + raw.length + 4)
  out[0] = 0x78
  out[1] = 0x01
  let outPos = 2
  let inPos = 0
  for (let b = 0; b < numBlocks; b++) {
    const chunkLen = Math.min(maxBlock, raw.length - inPos)
    const isFinal = b === numBlocks - 1 ? 1 : 0
    out[outPos++] = isFinal
    out[outPos++] = chunkLen & 0xff
    out[outPos++] = (chunkLen >>> 8) & 0xff
    const nlen = ~chunkLen & 0xffff
    out[outPos++] = nlen & 0xff
    out[outPos++] = (nlen >>> 8) & 0xff
    out.set(raw.subarray(inPos, inPos + chunkLen), outPos)
    outPos += chunkLen
    inPos += chunkLen
  }
  // Adler-32 checksum.
  let s1 = 1
  let s2 = 0
  for (let i = 0; i < raw.length; i++) {
    s1 = (s1 + raw[i]!) % 65521
    s2 = (s2 + s1) % 65521
  }
  writeU32BE(out, outPos, ((s2 << 16) | s1) >>> 0)
  return out
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function encodeBase64(bytes: Uint8Array): string {
  const len = bytes.length
  const parts: string[] = []
  let i = 0
  while (i + 3 <= len) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!
    parts.push(
      BASE64_ALPHABET[(n >>> 18) & 63]! +
        BASE64_ALPHABET[(n >>> 12) & 63]! +
        BASE64_ALPHABET[(n >>> 6) & 63]! +
        BASE64_ALPHABET[n & 63]!
    )
    i += 3
  }
  if (i < len) {
    const a = bytes[i]!
    const b = i + 1 < len ? bytes[i + 1]! : 0
    const n = (a << 16) | (b << 8)
    parts.push(
      `${BASE64_ALPHABET[(n >>> 18) & 63]!}${BASE64_ALPHABET[(n >>> 12) & 63]!}${i + 1 < len ? BASE64_ALPHABET[(n >>> 6) & 63]! : '='}=`
    )
  }
  return parts.join('')
}

/** Encodes a QR matrix as a 1-bit grayscale PNG (`data:image/png;base64,...`). */
export function encodeQrPngDataUrl(matrix: QrMatrix, options: QrImageOptions): string {
  const { size, modules } = matrix
  const { margin, scale, pixelSize } = resolveQrImageGeometry(size, options)
  const scaledMargin = margin * scale
  const dataEnd = pixelSize - scaledMargin
  const rowBytes = (pixelSize + 7) >>> 3
  const stride = rowBytes + 1
  const raw = new Uint8Array(pixelSize * stride)

  // Fill every scanline's pixel bits to white (0xFF) while leaving filter byte 0 at index 0.
  for (let y = 0; y < pixelSize; y++) {
    const rowStart = y * stride
    raw.fill(0xff, rowStart + 1, rowStart + stride)
    if (y >= scaledMargin && y < dataEnd) {
      const sy = Math.floor((y - scaledMargin) / scale)
      if (sy >= 0 && sy < size) {
        const modRow = sy * size
        for (let x = Math.ceil(scaledMargin); x < dataEnd; x++) {
          const sx = Math.floor((x - scaledMargin) / scale)
          if (sx >= 0 && sx < size && modules[modRow + sx] === 1) {
            const byteIdx = rowStart + 1 + (x >>> 3)
            raw[byteIdx] &= ~(1 << (7 - (x & 7)))
          }
        }
      }
    }
  }

  const compressed = zlibStored(raw)
  const totalLen = PNG_SIGNATURE.length + 25 + 12 + compressed.length + IEND_CHUNK.length
  const png = new Uint8Array(totalLen)
  let pos = 0

  png.set(PNG_SIGNATURE, pos)
  pos += PNG_SIGNATURE.length

  // IHDR (13 bytes: width, height, bitDepth=1, colorType=0 grayscale, compression=0, filter=0, interlace=0).
  writeU32BE(png, pos, 13)
  pos += 4
  const ihdrTypeStart = pos
  png[pos++] = 73 // I
  png[pos++] = 72 // H
  png[pos++] = 68 // D
  png[pos++] = 82 // R
  writeU32BE(png, pos, pixelSize)
  pos += 4
  writeU32BE(png, pos, pixelSize)
  pos += 4
  png[pos++] = 1 // 1-bit depth
  png[pos++] = 0 // grayscale
  png[pos++] = 0
  png[pos++] = 0
  png[pos++] = 0
  writeU32BE(png, pos, crc32Range(png, ihdrTypeStart, pos))
  pos += 4

  // IDAT
  writeU32BE(png, pos, compressed.length)
  pos += 4
  const idatTypeStart = pos
  png[pos++] = 73 // I
  png[pos++] = 68 // D
  png[pos++] = 65 // A
  png[pos++] = 84 // T
  png.set(compressed, pos)
  pos += compressed.length
  writeU32BE(png, pos, crc32Range(png, idatTypeStart, pos))
  pos += 4

  // IEND
  png.set(IEND_CHUNK, pos)

  return `data:image/png;base64,${encodeBase64(png)}`
}
