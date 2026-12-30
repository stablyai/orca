import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  buildQrSvgPath,
  createQrMatrix,
  encodeQrPngDataUrl,
  renderQrTerminalSmall,
  resolveQrImageGeometry,
  type QrEccLevel
} from './qr'

function readFormatBits(size: number, modules: Uint8Array): { fmt1: number; fmt2: number } {
  const at = (x: number, y: number): number => modules[y * size + x]!
  const coords1: [number, number][] = [
    [8, 0],
    [8, 1],
    [8, 2],
    [8, 3],
    [8, 4],
    [8, 5],
    [8, 7],
    [8, 8],
    [7, 8],
    [5, 8],
    [4, 8],
    [3, 8],
    [2, 8],
    [1, 8],
    [0, 8]
  ]
  let fmt1 = 0
  for (let i = 0; i < 15; i++) {
    fmt1 |= at(coords1[i]![0], coords1[i]![1]) << i
  }
  let fmt2 = 0
  for (let i = 0; i < 8; i++) {
    fmt2 |= at(size - 1 - i, 8) << i
  }
  for (let i = 8; i < 15; i++) {
    fmt2 |= at(8, size - 15 + i) << i
  }
  return { fmt1, fmt2 }
}

function readVersionBits(size: number, modules: Uint8Array): { v1: number; v2: number } {
  const at = (x: number, y: number): number => modules[y * size + x]!
  let v1 = 0
  let v2 = 0
  for (let i = 0; i < 18; i++) {
    const a = size - 11 + (i % 3)
    const b = Math.floor(i / 3)
    v1 |= at(a, b) << i
    v2 |= at(b, a) << i
  }
  return { v1, v2 }
}

describe('ISO/IEC 18004 QR encoder and renderers', () => {
  it('encodes valid BCH format and V7+ version patterns across all modes and rejects empty/overflow inputs', () => {
    const cases: [string, QrEccLevel][] = [
      ['12345678901234567890', 'L'],
      ['HTTPS://ORCA.DEV/PAIR', 'M'],
      ['orca://pair?v=2&h=host.local&k=abcDEF0123456789-_', 'Q'],
      ['日本語 🚀 UTF-8 payload'.repeat(12), 'H']
    ]
    let sawVersion7Plus = false
    for (const [text, level] of cases) {
      const mat = createQrMatrix(text, level)
      expect(mat.size).toBe(mat.version * 4 + 17)
      expect(mat.modules.length).toBe(mat.size * mat.size)
      // Dark module at (8, size - 8)
      expect(mat.modules[(mat.size - 8) * mat.size + 8]).toBe(1)
      // Both format copies match and satisfy BCH(15, 5)
      const { fmt1, fmt2 } = readFormatBits(mat.size, mat.modules)
      expect(fmt1).toBe(fmt2)
      let rem = fmt1 ^ 0x5412
      for (let bit = 14; bit >= 10; bit--) {
        if ((rem >>> bit) & 1) {
          rem ^= 0x537 << (bit - 10)
        }
      }
      expect(rem).toBe(0)
      if (mat.version >= 7) {
        sawVersion7Plus = true
        const { v1, v2 } = readVersionBits(mat.size, mat.modules)
        expect(v1).toBe(v2)
        expect(v1 >>> 12).toBe(mat.version)
        let vrem = v1
        for (let bit = 17; bit >= 12; bit--) {
          if ((vrem >>> bit) & 1) {
            vrem ^= 0x1f25 << (bit - 12)
          }
        }
        expect(vrem).toBe(0)
      }
    }
    expect(sawVersion7Plus).toBe(true)
    expect(() => createQrMatrix('', 'M')).toThrow('Empty QR code input')
    expect(() => createQrMatrix('x'.repeat(3000), 'M')).toThrow('Data too long for QR code')
  })

  it('produces valid 1-bit grayscale PNG data URLs with exact pixel geometry', () => {
    expect(resolveQrImageGeometry(45, { margin: 2, width: 256 }).pixelSize).toBe(256)
    expect(resolveQrImageGeometry(21, { margin: 2, width: 232 }).pixelSize).toBe(232)
    expect(resolveQrImageGeometry(21, { margin: 0, scale: 0.01 }).pixelSize).toBe(84)

    const mat = createQrMatrix('orca://pair?v=2&h=demo', 'M')
    const url = encodeQrPngDataUrl(mat, { margin: 4, scale: 2 })
    expect(url.startsWith('data:image/png;base64,')).toBe(true)
    const bytes = Buffer.from(url.slice('data:image/png;base64,'.length), 'base64')
    expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
    const expectedPx = (mat.size + 8) * 2
    expect(bytes.subarray(12, 16).toString('ascii')).toBe('IHDR')
    expect(bytes.readUInt32BE(16)).toBe(expectedPx)
    expect(bytes.readUInt32BE(20)).toBe(expectedPx)
    expect(bytes[24]).toBe(1)
    expect(bytes[25]).toBe(0)
    const idatLen = bytes.readUInt32BE(33)
    expect(bytes.subarray(37, 41).toString('ascii')).toBe('IDAT')
    const inflated = inflateSync(bytes.subarray(41, 41 + idatLen))
    const expectedStride = 1 + Math.ceil(expectedPx / 8)
    expect(inflated.length).toBe(expectedPx * expectedStride)
  })

  it('renders merged SVG path covering exact dark modules and compact ANSI terminal blocks', () => {
    const mat = createQrMatrix('https://orca.dev/install', 'M')
    const path = buildQrSvgPath(mat)
    const reconstructed = new Uint8Array(mat.size * mat.size)
    for (const match of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
      const x = Number(match[1])
      const y = Number(match[2])
      const w = Number(match[3])
      for (let dx = 0; dx < w; dx++) {
        reconstructed[y * mat.size + x + dx] = 1
      }
    }
    expect([...reconstructed]).toEqual([...mat.modules])

    const term = renderQrTerminalSmall(mat)
    expect(term.startsWith('\x1b[47m\x1b[30m')).toBe(true)
    expect(term.endsWith('\x1b[0m')).toBe(true)
    expect(term).toContain('▀')
    expect(term).toContain('▄')
  })
})
