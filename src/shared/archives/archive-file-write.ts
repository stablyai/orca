import type { FileHandle } from 'node:fs/promises'

export async function writeAll(
  handle: FileHandle,
  bytes: Uint8Array,
  signal?: AbortSignal
): Promise<void> {
  let offset = 0
  while (offset < bytes.byteLength) {
    signal?.throwIfAborted()
    const { bytesWritten } = await handle.write(bytes, offset, bytes.byteLength - offset)
    if (bytesWritten === 0) {
      throw new Error('Runtime archive write made no progress')
    }
    offset += bytesWritten
  }
}
