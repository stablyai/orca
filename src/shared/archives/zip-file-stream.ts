import type { FileHandle } from 'node:fs/promises'
import { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createInflateRaw, crc32 } from 'node:zlib'
import { errorMessage } from '../errors/error-message'
import { writeAll } from './archive-file-write'
import {
  EOCD_MAX_COMMENT,
  EOCD_MIN_BYTES,
  LOCAL_HEADER_MIN_BYTES,
  METHOD_DEFLATE,
  METHOD_STORED,
  ZIP64_EOCD_MIN_BYTES,
  ZIP64_LOCATOR_BYTES,
  locateCentralDirectoryInTail,
  parseCentralDirectoryBuffer,
  parseZip64Eocd,
  validateLocalHeader,
  verifyLocalFilename,
  type ZipCentralEntry
} from './zip-central-directory'

const STREAM_CHUNK_BYTES = 64 * 1024

async function readExactRange(
  handle: FileHandle,
  offset: number,
  length: number,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const buffer = new Uint8Array(length)
  let filled = 0
  while (filled < length) {
    signal?.throwIfAborted()
    const { bytesRead } = await handle.read(buffer, filled, length - filled, offset + filled)
    signal?.throwIfAborted()
    if (bytesRead === 0) {
      throw new Error('Unexpected EOF while reading ZIP archive')
    }
    filled += bytesRead
  }
  return buffer
}

export async function readZipCentralDirectoryFromFile(
  handle: FileHandle,
  fileSize: number,
  maxEntries: number,
  maxCentralDirectoryBytes: number,
  signal?: AbortSignal
): Promise<ZipCentralEntry[]> {
  if (fileSize < EOCD_MIN_BYTES) {
    throw new Error('Invalid ZIP archive: file too small')
  }
  const tailSize = Math.min(fileSize, EOCD_MIN_BYTES + EOCD_MAX_COMMENT + ZIP64_LOCATOR_BYTES)
  const tailOffset = fileSize - tailSize
  const tail = await readExactRange(handle, tailOffset, tailSize, signal)
  const located = locateCentralDirectoryInTail(tail, tailOffset, fileSize)
  const span =
    located.kind === 'span'
      ? located.span
      : parseZip64Eocd(
          await readExactRange(handle, located.zip64EocdOffset, ZIP64_EOCD_MIN_BYTES, signal),
          located.zip64EocdOffset,
          located.locatorFileOffset,
          located.eocd32
        )
  const cdEndLimit = located.kind === 'zip64' ? located.zip64EocdOffset : fileSize
  if (span.cdOffset + span.cdSize > cdEndLimit) {
    throw new Error('Invalid ZIP archive: central directory exceeds archive bounds')
  }
  if (span.totalEntries > maxEntries) {
    throw new Error('ZIP archive exceeds maximum entry count')
  }
  if (span.cdSize > maxCentralDirectoryBytes) {
    throw new Error('Invalid ZIP archive: central directory too large')
  }
  const cd = await readExactRange(handle, span.cdOffset, span.cdSize, signal)
  return parseCentralDirectoryBuffer(cd, span.totalEntries, maxEntries, span.cdOffset)
}

export async function streamZipEntryToFile(
  archiveHandle: FileHandle,
  entry: ZipCentralEntry,
  outHandle: FileHandle,
  maxBytes: number,
  signal?: AbortSignal
): Promise<number> {
  if (entry.method !== METHOD_STORED && entry.method !== METHOD_DEFLATE) {
    throw new Error(`Unsupported ZIP compression method: ${entry.method}`)
  }
  if (entry.uncompressedSize > maxBytes) {
    throw new Error('larger than expected')
  }
  if (entry.localHeaderOffset + LOCAL_HEADER_MIN_BYTES > entry.dataEndLimit) {
    throw new Error(`Invalid ZIP archive: local header out of bounds for ${entry.name}`)
  }
  const localHeader = await readExactRange(
    archiveHandle,
    entry.localHeaderOffset,
    LOCAL_HEADER_MIN_BYTES,
    signal
  )
  const { dataOffset, localNameLength, localFlags } = validateLocalHeader(localHeader, entry)
  const localNameBytes = await readExactRange(
    archiveHandle,
    entry.localHeaderOffset + LOCAL_HEADER_MIN_BYTES,
    localNameLength,
    signal
  )
  verifyLocalFilename(localNameBytes, localFlags, entry)

  let written = 0
  let runningCrc = 0

  if (entry.method === METHOD_STORED) {
    if (entry.compressedSize !== entry.uncompressedSize) {
      throw new Error(`Invalid ZIP archive: stored entry size mismatch for ${entry.name}`)
    }
    const chunkBuf = new Uint8Array(Math.min(STREAM_CHUNK_BYTES, Math.max(1, entry.compressedSize)))
    let remaining = entry.compressedSize
    let cursor = dataOffset
    while (remaining > 0) {
      signal?.throwIfAborted()
      const toRead = Math.min(chunkBuf.byteLength, remaining)
      const { bytesRead } = await archiveHandle.read(chunkBuf, 0, toRead, cursor)
      signal?.throwIfAborted()
      if (bytesRead === 0) {
        throw new Error('Unexpected EOF while reading stored ZIP entry')
      }
      const slice = chunkBuf.subarray(0, bytesRead)
      runningCrc = crc32(slice, runningCrc)
      await writeAll(outHandle, slice, signal)
      written += bytesRead
      cursor += bytesRead
      remaining -= bytesRead
    }
  } else {
    async function* readCompressedChunks(): AsyncGenerator<Uint8Array> {
      let remaining = entry.compressedSize
      let cursor = dataOffset
      while (remaining > 0) {
        signal?.throwIfAborted()
        const toRead = Math.min(STREAM_CHUNK_BYTES, remaining)
        // Fresh buffer per yield so zlib never races with an in-place overwrite on short reads.
        const chunkBuf = new Uint8Array(toRead)
        const { bytesRead } = await archiveHandle.read(chunkBuf, 0, toRead, cursor)
        signal?.throwIfAborted()
        if (bytesRead === 0) {
          throw new Error('Unexpected EOF while reading deflated ZIP entry')
        }
        cursor += bytesRead
        remaining -= bytesRead
        yield bytesRead === toRead ? chunkBuf : chunkBuf.subarray(0, bytesRead)
      }
    }

    let inFlightWrite: Promise<void> | null = null
    const writeSink = new Writable({
      highWaterMark: 32 * 1024,
      write(chunk: Buffer | Uint8Array, _encoding, callback) {
        const bytes =
          chunk instanceof Uint8Array
            ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
            : Buffer.from(chunk)
        if (written + bytes.byteLength > maxBytes) {
          callback(new Error('larger than expected'))
          return
        }
        if (written + bytes.byteLength > entry.uncompressedSize) {
          callback(new Error(`Invalid ZIP archive: unpacked size mismatch for ${entry.name}`))
          return
        }
        runningCrc = crc32(bytes, runningCrc)
        written += bytes.byteLength
        const pending = writeAll(outHandle, bytes, signal)
        inFlightWrite = pending
        pending.then(
          () => {
            if (inFlightWrite === pending) {
              inFlightWrite = null
            }
            callback()
          },
          (error) => {
            if (inFlightWrite === pending) {
              inFlightWrite = null
            }
            callback(error instanceof Error ? error : new Error(errorMessage(error)))
          }
        )
      },
      destroy(error, callback) {
        // Wait for any active write syscall before resolving pipeline so handle.close() / Windows cleanup cannot race.
        void (inFlightWrite ?? Promise.resolve()).then(
          () => callback(error),
          () => callback(error)
        )
      }
    })

    const inflater = createInflateRaw({ chunkSize: 16 * 1024 })
    await (signal
      ? pipeline(readCompressedChunks(), inflater, writeSink, { signal })
      : pipeline(readCompressedChunks(), inflater, writeSink))
  }

  if (written !== entry.uncompressedSize) {
    throw new Error(`Invalid ZIP archive: unpacked size mismatch for ${entry.name}`)
  }
  if (runningCrc !== entry.crc32) {
    throw new Error(`Invalid ZIP archive: CRC-32 mismatch for ${entry.name}`)
  }
  return written
}
