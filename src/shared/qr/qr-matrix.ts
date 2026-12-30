// ISO/IEC 18004:2015 QR Code matrix placement, masking, and penalty evaluation.

import { encodeQrCodewords } from './qr-segments'
import {
  ECC_FORMAT_BITS,
  eccLevelToIndex,
  getAlignmentPositions,
  getTotalModules,
  type QrEccIndex,
  type QrEccLevel
} from './qr-tables'

export type QrMatrix = {
  readonly version: number
  readonly size: number
  readonly modules: Uint8Array
}

function setFunctionModule(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  x: number,
  y: number,
  dark: boolean
): void {
  const idx = y * size + x
  modules[idx] = dark ? 1 : 0
  isFunction[idx] = 1
}

function drawFinderPattern(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  cx: number,
  cy: number
): void {
  for (let dy = -4; dy <= 4; dy++) {
    const yy = cy + dy
    if (yy < 0 || yy >= size) {
      continue
    }
    for (let dx = -4; dx <= 4; dx++) {
      const xx = cx + dx
      if (xx < 0 || xx >= size) {
        continue
      }
      const dist = Math.max(Math.abs(dx), Math.abs(dy))
      setFunctionModule(modules, isFunction, size, xx, yy, dist !== 2 && dist !== 4)
    }
  }
}

function drawAlignmentPattern(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  cx: number,
  cy: number
): void {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const dist = Math.max(Math.abs(dx), Math.abs(dy))
      setFunctionModule(modules, isFunction, size, cx + dx, cy + dy, dist !== 1)
    }
  }
}

function drawFormatBits(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  eccIdx: QrEccIndex,
  mask: number
): void {
  const data = (ECC_FORMAT_BITS[eccIdx]! << 3) | mask
  let rem = data
  for (let i = 0; i < 10; i++) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
  }
  const bits = ((data << 10) | rem) ^ 0x5412

  for (let i = 0; i <= 5; i++) {
    setFunctionModule(modules, isFunction, size, 8, i, ((bits >>> i) & 1) !== 0)
  }
  setFunctionModule(modules, isFunction, size, 8, 7, ((bits >>> 6) & 1) !== 0)
  setFunctionModule(modules, isFunction, size, 8, 8, ((bits >>> 7) & 1) !== 0)
  setFunctionModule(modules, isFunction, size, 7, 8, ((bits >>> 8) & 1) !== 0)
  for (let i = 9; i < 15; i++) {
    setFunctionModule(modules, isFunction, size, 14 - i, 8, ((bits >>> i) & 1) !== 0)
  }

  for (let i = 0; i < 8; i++) {
    setFunctionModule(modules, isFunction, size, size - 1 - i, 8, ((bits >>> i) & 1) !== 0)
  }
  for (let i = 8; i < 15; i++) {
    setFunctionModule(modules, isFunction, size, 8, size - 15 + i, ((bits >>> i) & 1) !== 0)
  }
  setFunctionModule(modules, isFunction, size, 8, size - 8, true)
}

function drawVersionBits(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  version: number
): void {
  if (version < 7) {
    return
  }
  let rem = version
  for (let i = 0; i < 12; i++) {
    rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
  }
  const bits = (version << 12) | rem
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) !== 0
    const a = size - 11 + (i % 3)
    const b = Math.floor(i / 3)
    setFunctionModule(modules, isFunction, size, a, b, dark)
    setFunctionModule(modules, isFunction, size, b, a, dark)
  }
}

function drawFunctionPatterns(
  modules: Uint8Array,
  isFunction: Uint8Array,
  version: number,
  size: number,
  eccIdx: QrEccIndex
): void {
  // Timing patterns.
  for (let i = 0; i < size; i++) {
    setFunctionModule(modules, isFunction, size, 6, i, (i & 1) === 0)
    setFunctionModule(modules, isFunction, size, i, 6, (i & 1) === 0)
  }
  // 3 finder patterns + separators.
  drawFinderPattern(modules, isFunction, size, 3, 3)
  drawFinderPattern(modules, isFunction, size, size - 4, 3)
  drawFinderPattern(modules, isFunction, size, 3, size - 4)

  // Alignment patterns.
  const alignCoords = getAlignmentPositions(version)
  const numAlign = alignCoords.length
  for (let i = 0; i < numAlign; i++) {
    for (let j = 0; j < numAlign; j++) {
      if (
        !(i === 0 && j === 0) &&
        !(i === 0 && j === numAlign - 1) &&
        !(i === numAlign - 1 && j === 0)
      ) {
        drawAlignmentPattern(modules, isFunction, size, alignCoords[i]!, alignCoords[j]!)
      }
    }
  }

  // Reserve format info (final bits written after mask selection) and version info.
  drawFormatBits(modules, isFunction, size, eccIdx, 0)
  drawVersionBits(modules, isFunction, size, version)
}

function drawCodewords(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  codewords: Uint8Array
): void {
  let bitIdx = 0
  const totalBits = codewords.length * 8
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) {
      right = 5
    }
    const upward = ((right + 1) & 2) === 0
    for (let vert = 0; vert < size; vert++) {
      const y = upward ? size - 1 - vert : vert
      for (let j = 0; j < 2; j++) {
        const x = right - j
        const idx = y * size + x
        if (isFunction[idx] === 0) {
          if (bitIdx < totalBits) {
            modules[idx] = (codewords[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1
          }
          bitIdx++
        }
      }
    }
  }
}

function applyMask(modules: Uint8Array, isFunction: Uint8Array, size: number, mask: number): void {
  switch (mask) {
    case 0:
      for (let y = 0; y < size; y++) {
        const rowOff = y * size
        for (let x = y & 1; x < size; x += 2) {
          const idx = rowOff + x
          if (isFunction[idx] === 0) {
            modules[idx] ^= 1
          }
        }
      }
      return
    case 1:
      for (let y = 0; y < size; y += 2) {
        const rowOff = y * size
        for (let x = 0; x < size; x++) {
          const idx = rowOff + x
          if (isFunction[idx] === 0) {
            modules[idx] ^= 1
          }
        }
      }
      return
    case 2:
      for (let y = 0; y < size; y++) {
        const rowOff = y * size
        for (let x = 0; x < size; x += 3) {
          const idx = rowOff + x
          if (isFunction[idx] === 0) {
            modules[idx] ^= 1
          }
        }
      }
      return
    case 3:
      for (let y = 0; y < size; y++) {
        const rowOff = y * size
        const startX = (3 - (y % 3)) % 3
        for (let x = startX; x < size; x += 3) {
          const idx = rowOff + x
          if (isFunction[idx] === 0) {
            modules[idx] ^= 1
          }
        }
      }
      return
    case 4:
      for (let y = 0; y < size; y++) {
        const rowOff = y * size
        const yHalf = y >>> 1
        for (let x = 0; x < size; x++) {
          if ((((x / 3) | 0) + yHalf) % 2 === 0) {
            const idx = rowOff + x
            if (isFunction[idx] === 0) {
              modules[idx] ^= 1
            }
          }
        }
      }
      return
    case 5:
      for (let y = 0; y < size; y++) {
        const rowOff = y * size
        for (let x = 0; x < size; x++) {
          const xy = x * y
          if ((xy & 1) + (xy % 3) === 0) {
            const idx = rowOff + x
            if (isFunction[idx] === 0) {
              modules[idx] ^= 1
            }
          }
        }
      }
      return
    case 6:
      for (let y = 0; y < size; y++) {
        const rowOff = y * size
        for (let x = 0; x < size; x++) {
          const xy = x * y
          if ((((xy & 1) + (xy % 3)) & 1) === 0) {
            const idx = rowOff + x
            if (isFunction[idx] === 0) {
              modules[idx] ^= 1
            }
          }
        }
      }
      return
    default:
      for (let y = 0; y < size; y++) {
        const rowOff = y * size
        for (let x = 0; x < size; x++) {
          if (((((x + y) & 1) + ((x * y) % 3)) & 1) === 0) {
            const idx = rowOff + x
            if (isFunction[idx] === 0) {
              modules[idx] ^= 1
            }
          }
        }
      }
  }
}

function computePenaltyScore(modules: Uint8Array, size: number): number {
  let result = 0
  let dark = 0

  // Rules 1, 3, and 4 (dark count) across rows, plus Rule 2 (2x2 blocks).
  for (let y = 0; y < size; y++) {
    const rowOff = y * size
    let runColor = -1
    let runLen = 0
    let bits = 0
    for (let x = 0; x < size; x++) {
      const bit = modules[rowOff + x]!
      dark += bit
      if (bit === runColor) {
        runLen++
        if (runLen === 5) {
          result += 3
        } else if (runLen > 5) {
          result++
        }
      } else {
        runColor = bit
        runLen = 1
      }
      bits = ((bits << 1) & 0x7ff) | bit
      if (x >= 10 && (bits === 0x5d0 || bits === 0x05d)) {
        result += 40
      }
    }
    if (y + 1 < size) {
      const nextRow = rowOff + size
      for (let x = 0; x < size - 1; x++) {
        const c = modules[rowOff + x]!
        if (
          c === modules[rowOff + x + 1] &&
          c === modules[nextRow + x] &&
          c === modules[nextRow + x + 1]
        ) {
          result += 3
        }
      }
    }
  }

  // Rules 1 and 3 across columns.
  for (let x = 0; x < size; x++) {
    let runColor = -1
    let runLen = 0
    let bits = 0
    for (let y = 0; y < size; y++) {
      const bit = modules[y * size + x]!
      if (bit === runColor) {
        runLen++
        if (runLen === 5) {
          result += 3
        } else if (runLen > 5) {
          result++
        }
      } else {
        runColor = bit
        runLen = 1
      }
      bits = ((bits << 1) & 0x7ff) | bit
      if (y >= 10 && (bits === 0x5d0 || bits === 0x05d)) {
        result += 40
      }
    }
  }

  // Rule 4: balance of dark vs light modules in 5% steps from 50%.
  const total = size * size
  const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1
  if (k > 0) {
    result += k * 10
  }
  return result
}

export function createQrMatrix(text: string, level: QrEccLevel = 'M'): QrMatrix {
  const eccIdx = eccLevelToIndex(level)
  const { version, codewords } = encodeQrCodewords(text, eccIdx)
  const size = getTotalModules(version)
  const modules = new Uint8Array(size * size)
  const isFunction = new Uint8Array(size * size)

  drawFunctionPatterns(modules, isFunction, version, size, eccIdx)
  drawCodewords(modules, isFunction, size, codewords)

  let bestMask = 0
  let bestPenalty = Number.MAX_SAFE_INTEGER
  for (let mask = 0; mask < 8; mask++) {
    applyMask(modules, isFunction, size, mask)
    drawFormatBits(modules, isFunction, size, eccIdx, mask)
    const penalty = computePenaltyScore(modules, size)
    if (penalty < bestPenalty) {
      bestPenalty = penalty
      bestMask = mask
    }
    applyMask(modules, isFunction, size, mask)
  }

  applyMask(modules, isFunction, size, bestMask)
  drawFormatBits(modules, isFunction, size, eccIdx, bestMask)
  return { version, size, modules }
}
