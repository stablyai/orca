// Bounds-checked ISO BMFF / QuickTime box iteration and top-level moov locator.

const MAX_TOP_LEVEL_BOXES = 64
const MAX_MOOV_BYTES = 8 * 1024 * 1024
const IMAGE_ONLY_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1', 'avif', 'avis'])
const FIRST_BOX_TYPES = new Set(['ftyp', 'moov', 'mdat', 'wide', 'free'])

export type Mp4RangeReader = (
  offset: number,
  length: number,
  signal: AbortSignal
) => Promise<Uint8Array>

export type Mp4BoxSlice = {
  type: string
  offset: number
  headerSize: number
  size: number
  dataStart: number
  end: number
}

export function ascii4(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset]!,
    bytes[offset + 1]!,
    bytes[offset + 2]!,
    bytes[offset + 3]!
  )
}

export function hex2(value: number): string {
  return value.toString(16).toUpperCase().padStart(2, '0')
}

export function readU64Safe(view: DataView, offset: number): number | null {
  const hi = view.getUint32(offset, false)
  const lo = view.getUint32(offset + 4, false)
  return hi > 0x1fffff ? null : hi * 0x1_0000_0000 + lo
}

export function readI64Safe(view: DataView, offset: number): number | null {
  const hi = view.getInt32(offset, false)
  const lo = view.getUint32(offset + 4, false)
  return hi < -0x200000 || hi > 0x1fffff ? null : hi * 0x1_0000_0000 + lo
}

export function iterateBoxes(
  bytes: Uint8Array,
  start: number,
  end: number,
  allowEofSizeZero = false
): Mp4BoxSlice[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const boxes: Mp4BoxSlice[] = []
  let offset = start
  while (offset + 8 <= end) {
    const rawSize = view.getUint32(offset, false)
    const type = ascii4(bytes, offset + 4)
    let headerSize = 8
    let size = rawSize
    if (rawSize === 1) {
      if (offset + 16 > end) {
        break
      }
      const large = readU64Safe(view, offset + 8)
      if (large === null || large < 16) {
        break
      }
      headerSize = 16
      size = large
    } else if (rawSize === 0) {
      if (!allowEofSizeZero) {
        break
      }
      size = end - offset
    } else if (rawSize < 8) {
      break
    }
    const boxEnd = offset + size
    if (boxEnd > end || boxEnd <= offset) {
      break
    }
    boxes.push({ type, offset, headerSize, size, dataStart: offset + headerSize, end: boxEnd })
    offset = boxEnd
  }
  return boxes
}

export function findBox(
  bytes: Uint8Array,
  start: number,
  end: number,
  type: string
): Mp4BoxSlice | null {
  for (const box of iterateBoxes(bytes, start, end)) {
    if (box.type === type) {
      return box
    }
  }
  return null
}

/** The box that starts at `header`; null when it is damaged or runs past the end of the file. */
function readTopLevelBox(
  header: Uint8Array,
  bytesToFileEnd: number
): Pick<Mp4BoxSlice, 'type' | 'headerSize' | 'size'> | null {
  if (header.byteLength < 8) {
    return null
  }
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength)
  const rawSize = view.getUint32(0, false)
  const headerSize = rawSize === 1 ? 16 : 8
  if (header.byteLength < headerSize) {
    return null
  }
  // A raw size of 1 means a 64-bit size follows; 0 means the box runs to the end of the file.
  const size = rawSize === 1 ? readU64Safe(view, 8) : rawSize || bytesToFileEnd
  return size === null || size < headerSize || size > bytesToFileEnd
    ? null
    : { type: ascii4(header, 4), headerSize, size }
}

/** Walks top-level boxes via range reads to locate and fetch the moov box (fast-start or EOF). */
export async function locateMoovBox(
  readRange: Mp4RangeReader,
  fileSize: number,
  signal: AbortSignal
): Promise<Uint8Array | null> {
  if (fileSize < 16) {
    return null
  }
  let cursor = 0
  for (let hop = 0; hop < MAX_TOP_LEVEL_BOXES && cursor + 8 <= fileSize; hop += 1) {
    const header = await readRange(cursor, Math.min(16, fileSize - cursor), signal)
    const box = readTopLevelBox(header, fileSize - cursor)
    if (!box || (hop === 0 && !FIRST_BOX_TYPES.has(box.type))) {
      return null
    }
    const { type, headerSize, size } = box
    if (hop === 0 && type === 'ftyp') {
      if (size < headerSize + 4 || size > 4096) {
        return null
      }
      const brandBytes =
        header.byteLength >= headerSize + 4
          ? header.subarray(headerSize, headerSize + 4)
          : await readRange(cursor + headerSize, 4, signal)
      const brand = brandBytes.byteLength >= 4 ? ascii4(brandBytes, 0) : ''
      if (IMAGE_ONLY_BRANDS.has(brand)) {
        return null
      }
    }
    if (type === 'moov') {
      if (size < headerSize + 8 || size > MAX_MOOV_BYTES) {
        return null
      }
      const moov = await readRange(cursor, size, signal)
      return moov.byteLength === size ? moov : null
    }
    cursor += size
  }
  return null
}
