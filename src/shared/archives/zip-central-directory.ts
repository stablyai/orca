import { promisify } from 'node:util'
import { crc32, inflateRaw } from 'node:zlib'

const inflateRawAsync = promisify(inflateRaw)

const SIG_LOCAL_FILE = 0x04034b50
const SIG_CENTRAL_DIR = 0x02014b50
const SIG_EOCD = 0x06054b50
const SIG_ZIP64_LOCATOR = 0x07064b50
const SIG_ZIP64_EOCD = 0x06064b50

export const EOCD_MIN_BYTES = 22
export const EOCD_MAX_COMMENT = 65_535
export const ZIP64_LOCATOR_BYTES = 20
export const ZIP64_EOCD_MIN_BYTES = 56
const CENTRAL_HEADER_MIN_BYTES = 46
export const LOCAL_HEADER_MIN_BYTES = 30

export const METHOD_STORED = 0
export const METHOD_DEFLATE = 8
const FLAG_ENCRYPTED = 0x0001
const FLAG_DATA_DESCRIPTOR = 0x0008
const FLAG_UTF8 = 0x0800
const EXTRA_ZIP64 = 0x0001

const MAX_ZLIB_OUTPUT_BYTES = 0xffff_ffff

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true })
const latin1Decoder = new TextDecoder('iso-8859-1')

export type ZipCentralEntry = {
  readonly name: string
  readonly flags: number
  readonly method: number
  readonly crc32: number
  readonly compressedSize: number
  readonly uncompressedSize: number
  readonly localHeaderOffset: number
  /** Exclusive upper bound for local header + payload bytes (start of central directory). */
  readonly dataEndLimit: number
}

export type CentralDirectorySpan = {
  readonly totalEntries: number
  readonly cdOffset: number
  readonly cdSize: number
}

export type Eocd32Fields = {
  readonly diskNumber: number
  readonly cdStartDisk: number
  readonly entriesOnDisk: number
  readonly totalEntries: number
  readonly cdSize: number
  readonly cdOffset: number
}

export type LocatedCentralDirectory =
  | { readonly kind: 'span'; readonly span: CentralDirectorySpan }
  | {
      readonly kind: 'zip64'
      readonly zip64EocdOffset: number
      readonly locatorFileOffset: number
      readonly eocd32: Eocd32Fields
    }

function decodeZipFilename(bytes: Uint8Array, flags: number): string {
  if ((flags & FLAG_UTF8) !== 0) {
    return utf8FatalDecoder.decode(bytes)
  }
  try {
    return utf8FatalDecoder.decode(bytes)
  } catch {
    return latin1Decoder.decode(bytes)
  }
}

function readSafeUint64LE(view: DataView, offset: number): number {
  const value = view.getBigUint64(offset, true)
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('ZIP64 field exceeds safe integer range')
  }
  return Number(value)
}

function findEocdInTail(tail: Uint8Array, tailFileOffset: number, fileSize: number): number {
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength)
  for (let i = tail.byteLength - EOCD_MIN_BYTES; i >= 0; i -= 1) {
    if (view.getUint32(i, true) !== SIG_EOCD) {
      continue
    }
    const commentLength = view.getUint16(i + 20, true)
    if (tailFileOffset + i + EOCD_MIN_BYTES + commentLength === fileSize) {
      return i
    }
  }
  throw new Error('Invalid ZIP archive: end of central directory not found')
}

export function parseZip64Eocd(
  record: Uint8Array,
  zip64EocdOffset: number,
  locatorFileOffset: number,
  eocd32: Eocd32Fields
): CentralDirectorySpan {
  if (record.byteLength < ZIP64_EOCD_MIN_BYTES) {
    throw new Error('Invalid ZIP archive: truncated ZIP64 end of central directory')
  }
  const view = new DataView(record.buffer, record.byteOffset, record.byteLength)
  if (view.getUint32(0, true) !== SIG_ZIP64_EOCD) {
    throw new Error('Invalid ZIP archive: malformed ZIP64 end of central directory')
  }
  const recordSize = readSafeUint64LE(view, 4)
  if (recordSize < 44 || zip64EocdOffset + 12 + recordSize > locatorFileOffset) {
    throw new Error('Invalid ZIP archive: invalid ZIP64 record size')
  }
  const diskNumber = view.getUint32(16, true)
  const cdStartDisk = view.getUint32(20, true)
  const entriesOnDisk = readSafeUint64LE(view, 24)
  const totalEntries = readSafeUint64LE(view, 32)
  const cdSize = readSafeUint64LE(view, 40)
  const cdOffset = readSafeUint64LE(view, 48)
  if (diskNumber !== 0 || cdStartDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new Error('Multi-disk ZIP archives are not supported')
  }
  // Cross-check every non-sentinel 32-bit EOCD field against the ZIP64 EOCD (APPNOTE 4.3.14).
  if (
    (eocd32.diskNumber !== 0xffff && eocd32.diskNumber !== diskNumber) ||
    (eocd32.cdStartDisk !== 0xffff && eocd32.cdStartDisk !== cdStartDisk) ||
    (eocd32.entriesOnDisk !== 0xffff && eocd32.entriesOnDisk !== entriesOnDisk) ||
    (eocd32.totalEntries !== 0xffff && eocd32.totalEntries !== totalEntries) ||
    (eocd32.cdSize !== 0xffff_ffff && eocd32.cdSize !== cdSize) ||
    (eocd32.cdOffset !== 0xffff_ffff && eocd32.cdOffset !== cdOffset)
  ) {
    throw new Error('Invalid ZIP archive: ZIP64 and EOCD metadata mismatch')
  }
  return { totalEntries, cdOffset, cdSize }
}

export function locateCentralDirectoryInTail(
  tail: Uint8Array,
  tailFileOffset: number,
  fileSize: number
): LocatedCentralDirectory {
  const eocdTailIndex = findEocdInTail(tail, tailFileOffset, fileSize)
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength)
  const eocd32: Eocd32Fields = {
    diskNumber: view.getUint16(eocdTailIndex + 4, true),
    cdStartDisk: view.getUint16(eocdTailIndex + 6, true),
    entriesOnDisk: view.getUint16(eocdTailIndex + 8, true),
    totalEntries: view.getUint16(eocdTailIndex + 10, true),
    cdSize: view.getUint32(eocdTailIndex + 12, true),
    cdOffset: view.getUint32(eocdTailIndex + 16, true)
  }

  const needsZip64 =
    eocd32.diskNumber === 0xffff ||
    eocd32.cdStartDisk === 0xffff ||
    eocd32.entriesOnDisk === 0xffff ||
    eocd32.totalEntries === 0xffff ||
    eocd32.cdSize === 0xffff_ffff ||
    eocd32.cdOffset === 0xffff_ffff

  const eocdFileOffset = tailFileOffset + eocdTailIndex
  const locatorTailIndex = eocdTailIndex - ZIP64_LOCATOR_BYTES
  const locatorFileOffset = eocdFileOffset - ZIP64_LOCATOR_BYTES
  // Only inspect a ZIP64 locator when EOCD requires ZIP64 or leaves room outside the 32-bit CD.
  const canHaveZip64Locator =
    needsZip64 ||
    eocd32.cdOffset + eocd32.cdSize + ZIP64_EOCD_MIN_BYTES + ZIP64_LOCATOR_BYTES <= eocdFileOffset
  if (
    canHaveZip64Locator &&
    locatorTailIndex >= 0 &&
    view.getUint32(locatorTailIndex, true) === SIG_ZIP64_LOCATOR
  ) {
    const zip64Disk = view.getUint32(locatorTailIndex + 4, true)
    const zip64EocdOffset = readSafeUint64LE(view, locatorTailIndex + 8)
    const totalDisks = view.getUint32(locatorTailIndex + 16, true)
    if (zip64Disk !== 0 || totalDisks > 1) {
      throw new Error('Multi-disk ZIP archives are not supported')
    }
    if (zip64EocdOffset + ZIP64_EOCD_MIN_BYTES > locatorFileOffset) {
      throw new Error('Invalid ZIP archive: ZIP64 end of central directory out of range')
    }
    return { kind: 'zip64', zip64EocdOffset, locatorFileOffset, eocd32 }
  }

  if (needsZip64) {
    throw new Error('Invalid ZIP archive: missing ZIP64 locator')
  }
  if (
    eocd32.diskNumber !== 0 ||
    eocd32.cdStartDisk !== 0 ||
    eocd32.entriesOnDisk !== eocd32.totalEntries
  ) {
    throw new Error('Multi-disk ZIP archives are not supported')
  }
  if (eocd32.cdOffset + eocd32.cdSize > eocdFileOffset) {
    throw new Error('Invalid ZIP archive: central directory exceeds archive bounds')
  }
  return {
    kind: 'span',
    span: { totalEntries: eocd32.totalEntries, cdOffset: eocd32.cdOffset, cdSize: eocd32.cdSize }
  }
}

function parseZip64ExtraField(
  extra: Uint8Array,
  initial: {
    uncompressedSize: number
    compressedSize: number
    localHeaderOffset: number
    diskNumberStart: number
  }
): {
  uncompressedSize: number
  compressedSize: number
  localHeaderOffset: number
  diskNumberStart: number
} {
  let { uncompressedSize, compressedSize, localHeaderOffset, diskNumberStart } = initial
  const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength)
  let pos = 0
  let foundZip64 = false
  while (pos + 4 <= extra.byteLength) {
    const headerId = view.getUint16(pos, true)
    const dataSize = view.getUint16(pos + 2, true)
    pos += 4
    if (pos + dataSize > extra.byteLength) {
      throw new Error('Invalid ZIP archive: truncated extra field')
    }
    if (headerId === EXTRA_ZIP64) {
      foundZip64 = true
      let fieldPos = pos
      const fieldEnd = pos + dataSize
      if (uncompressedSize === 0xffff_ffff) {
        if (fieldPos + 8 > fieldEnd) {
          throw new Error('Invalid ZIP archive: truncated ZIP64 uncompressed size')
        }
        uncompressedSize = readSafeUint64LE(view, fieldPos)
        fieldPos += 8
      }
      if (compressedSize === 0xffff_ffff) {
        if (fieldPos + 8 > fieldEnd) {
          throw new Error('Invalid ZIP archive: truncated ZIP64 compressed size')
        }
        compressedSize = readSafeUint64LE(view, fieldPos)
        fieldPos += 8
      }
      if (localHeaderOffset === 0xffff_ffff) {
        if (fieldPos + 8 > fieldEnd) {
          throw new Error('Invalid ZIP archive: truncated ZIP64 local header offset')
        }
        localHeaderOffset = readSafeUint64LE(view, fieldPos)
        fieldPos += 8
      }
      if (diskNumberStart === 0xffff) {
        if (fieldPos + 4 > fieldEnd) {
          throw new Error('Invalid ZIP archive: truncated ZIP64 disk number')
        }
        diskNumberStart = view.getUint32(fieldPos, true)
      }
      break
    }
    pos += dataSize
  }
  if (!foundZip64) {
    throw new Error('Invalid ZIP archive: missing ZIP64 extra field')
  }
  return { uncompressedSize, compressedSize, localHeaderOffset, diskNumberStart }
}

export function parseCentralDirectoryBuffer(
  cd: Uint8Array,
  totalEntries: number,
  maxEntries: number,
  cdOffset: number
): ZipCentralEntry[] {
  if (totalEntries > maxEntries) {
    throw new Error('ZIP archive exceeds maximum entry count')
  }
  const view = new DataView(cd.buffer, cd.byteOffset, cd.byteLength)
  const entries: ZipCentralEntry[] = []
  let pos = 0
  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + CENTRAL_HEADER_MIN_BYTES > cd.byteLength) {
      throw new Error('Invalid ZIP archive: truncated central directory entry')
    }
    if (view.getUint32(pos, true) !== SIG_CENTRAL_DIR) {
      throw new Error('Invalid ZIP archive: invalid central directory signature')
    }
    const flags = view.getUint16(pos + 8, true)
    if ((flags & FLAG_ENCRYPTED) !== 0) {
      throw new Error('Encrypted ZIP entries are not supported')
    }
    const method = view.getUint16(pos + 10, true)
    if (method !== METHOD_STORED && method !== METHOD_DEFLATE) {
      throw new Error(`Unsupported ZIP compression method: ${method}`)
    }
    const entryCrc = view.getUint32(pos + 16, true)
    let compressedSize = view.getUint32(pos + 20, true)
    let uncompressedSize = view.getUint32(pos + 24, true)
    const nameLength = view.getUint16(pos + 28, true)
    const extraLength = view.getUint16(pos + 30, true)
    const commentLength = view.getUint16(pos + 32, true)
    let diskNumberStart = view.getUint16(pos + 34, true)
    let localHeaderOffset = view.getUint32(pos + 42, true)

    const nameStart = pos + CENTRAL_HEADER_MIN_BYTES
    const extraStart = nameStart + nameLength
    const nextPos = extraStart + extraLength + commentLength
    if (nextPos > cd.byteLength) {
      throw new Error('Invalid ZIP archive: central directory entry exceeds bounds')
    }

    if (
      compressedSize === 0xffff_ffff ||
      uncompressedSize === 0xffff_ffff ||
      localHeaderOffset === 0xffff_ffff ||
      diskNumberStart === 0xffff
    ) {
      const resolved = parseZip64ExtraField(cd.subarray(extraStart, extraStart + extraLength), {
        uncompressedSize,
        compressedSize,
        localHeaderOffset,
        diskNumberStart
      })
      uncompressedSize = resolved.uncompressedSize
      compressedSize = resolved.compressedSize
      localHeaderOffset = resolved.localHeaderOffset
      diskNumberStart = resolved.diskNumberStart
    }
    if (diskNumberStart !== 0) {
      throw new Error('Multi-disk ZIP archives are not supported')
    }
    if (localHeaderOffset + LOCAL_HEADER_MIN_BYTES > cdOffset) {
      throw new Error('Invalid ZIP archive: local header offset exceeds central directory start')
    }

    const name = decodeZipFilename(cd.subarray(nameStart, extraStart), flags)
    entries.push({
      name,
      flags,
      method,
      crc32: entryCrc,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      dataEndLimit: cdOffset
    })
    pos = nextPos
  }
  if (pos !== cd.byteLength) {
    throw new Error('Invalid ZIP archive: trailing central directory data')
  }
  return entries
}

export function validateLocalHeader(
  localHeader: Uint8Array,
  entry: ZipCentralEntry
): { readonly dataOffset: number; readonly localNameLength: number; readonly localFlags: number } {
  if (localHeader.byteLength < LOCAL_HEADER_MIN_BYTES) {
    throw new Error(`Invalid ZIP archive: truncated local header for ${entry.name}`)
  }
  const view = new DataView(localHeader.buffer, localHeader.byteOffset, localHeader.byteLength)
  if (view.getUint32(0, true) !== SIG_LOCAL_FILE) {
    throw new Error(`Invalid ZIP archive: malformed local header for ${entry.name}`)
  }
  const localFlags = view.getUint16(6, true)
  if ((localFlags & FLAG_ENCRYPTED) !== 0) {
    throw new Error('Encrypted ZIP entries are not supported')
  }
  if (view.getUint16(8, true) !== entry.method) {
    throw new Error(`Invalid ZIP archive: compression method mismatch for ${entry.name}`)
  }
  if ((localFlags & FLAG_DATA_DESCRIPTOR) === 0) {
    const localCrc = view.getUint32(14, true)
    const localCompressed = view.getUint32(18, true)
    const localUncompressed = view.getUint32(22, true)
    if (
      localCrc !== entry.crc32 ||
      (localCompressed !== 0xffff_ffff && localCompressed !== entry.compressedSize) ||
      (localUncompressed !== 0xffff_ffff && localUncompressed !== entry.uncompressedSize)
    ) {
      throw new Error(`Invalid ZIP archive: local/central metadata mismatch for ${entry.name}`)
    }
  }
  const localNameLength = view.getUint16(26, true)
  const localExtraLength = view.getUint16(28, true)
  const dataOffset =
    entry.localHeaderOffset + LOCAL_HEADER_MIN_BYTES + localNameLength + localExtraLength
  if (dataOffset + entry.compressedSize > entry.dataEndLimit) {
    throw new Error(`Invalid ZIP archive: entry data exceeds archive bounds for ${entry.name}`)
  }
  return { dataOffset, localNameLength, localFlags }
}

export function verifyLocalFilename(
  localNameBytes: Uint8Array,
  localFlags: number,
  entry: ZipCentralEntry
): void {
  if (decodeZipFilename(localNameBytes, localFlags) !== entry.name) {
    throw new Error(`Invalid ZIP archive: local/central filename mismatch for ${entry.name}`)
  }
}

export function parseZipCentralDirectory(
  archive: Uint8Array,
  maxEntries: number
): ZipCentralEntry[] {
  const fileSize = archive.byteLength
  if (fileSize < EOCD_MIN_BYTES) {
    throw new Error('Invalid ZIP archive: file too small')
  }
  const tailSize = Math.min(fileSize, EOCD_MIN_BYTES + EOCD_MAX_COMMENT + ZIP64_LOCATOR_BYTES)
  const tailOffset = fileSize - tailSize
  const located = locateCentralDirectoryInTail(archive.subarray(tailOffset), tailOffset, fileSize)
  const span =
    located.kind === 'span'
      ? located.span
      : parseZip64Eocd(
          archive.subarray(located.zip64EocdOffset, located.zip64EocdOffset + ZIP64_EOCD_MIN_BYTES),
          located.zip64EocdOffset,
          located.locatorFileOffset,
          located.eocd32
        )
  const cdEndLimit = located.kind === 'zip64' ? located.zip64EocdOffset : fileSize
  if (span.cdOffset + span.cdSize > cdEndLimit) {
    throw new Error('Invalid ZIP archive: central directory exceeds archive bounds')
  }
  return parseCentralDirectoryBuffer(
    archive.subarray(span.cdOffset, span.cdOffset + span.cdSize),
    span.totalEntries,
    maxEntries,
    span.cdOffset
  )
}

export async function readZipEntryBytes(
  archive: Uint8Array,
  entry: ZipCentralEntry,
  maxOutputBytes: number
): Promise<Uint8Array> {
  if (entry.method !== METHOD_STORED && entry.method !== METHOD_DEFLATE) {
    throw new Error(`Unsupported ZIP compression method: ${entry.method}`)
  }
  if (entry.uncompressedSize > maxOutputBytes) {
    throw new Error(`ZIP entry exceeds maximum unpacked size: ${entry.name}`)
  }
  const dataLimit = Math.min(entry.dataEndLimit, archive.byteLength)
  if (entry.localHeaderOffset + LOCAL_HEADER_MIN_BYTES > dataLimit) {
    throw new Error(`Invalid ZIP archive: local header out of bounds for ${entry.name}`)
  }
  const { dataOffset, localNameLength, localFlags } = validateLocalHeader(
    archive.subarray(entry.localHeaderOffset, entry.localHeaderOffset + LOCAL_HEADER_MIN_BYTES),
    entry
  )
  if (dataOffset + entry.compressedSize > dataLimit) {
    throw new Error(`Invalid ZIP archive: entry data exceeds archive bounds for ${entry.name}`)
  }
  verifyLocalFilename(
    archive.subarray(
      entry.localHeaderOffset + LOCAL_HEADER_MIN_BYTES,
      entry.localHeaderOffset + LOCAL_HEADER_MIN_BYTES + localNameLength
    ),
    localFlags,
    entry
  )
  const compressed = archive.subarray(dataOffset, dataOffset + entry.compressedSize)
  let output: Uint8Array
  if (entry.method === METHOD_STORED) {
    if (entry.compressedSize !== entry.uncompressedSize) {
      throw new Error(`Invalid ZIP archive: stored entry size mismatch for ${entry.name}`)
    }
    output = compressed.slice()
  } else {
    // Bound inflation by the declared entry size so a lying header cannot amplify up to remainingBudget.
    const effectiveLimit = Math.min(maxOutputBytes, entry.uncompressedSize)
    const cap = Math.min(MAX_ZLIB_OUTPUT_BYTES, Math.max(1, effectiveLimit))
    let inflated: Buffer
    try {
      inflated = await inflateRawAsync(compressed, { maxOutputLength: cap })
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ERR_BUFFER_TOO_LARGE') {
        if (entry.uncompressedSize < maxOutputBytes) {
          throw new Error(`Invalid ZIP archive: unpacked size mismatch for ${entry.name}`)
        }
        throw new Error(`ZIP entry exceeds maximum unpacked size: ${entry.name}`)
      }
      throw error
    }
    if (inflated.byteLength > maxOutputBytes) {
      throw new Error(`ZIP entry exceeds maximum unpacked size: ${entry.name}`)
    }
    if (inflated.byteLength !== entry.uncompressedSize) {
      throw new Error(`Invalid ZIP archive: unpacked size mismatch for ${entry.name}`)
    }
    output = new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength)
  }
  if (crc32(output) !== entry.crc32) {
    throw new Error(`Invalid ZIP archive: CRC-32 mismatch for ${entry.name}`)
  }
  return output
}
