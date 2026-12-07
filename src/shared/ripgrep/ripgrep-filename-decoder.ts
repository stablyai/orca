import { isUtf8 } from 'node:buffer'
import { FILE_INVENTORY_MAX_PATH_BYTES } from '../file-listing/file-inventory-budget'

export class RipgrepFilenameError extends Error {}

const FILENAME_TOO_LONG = 'File listing contains a filename that is too long'

/**
 * Decodes `rg --null` output into whole NUL-terminated names. A name that is not valid UTF-8 is
 * skipped: replacement decoding could alias another existing file, and one such name must not
 * fail the whole listing. Any complete or partial name longer than the path cap fails the listing,
 * whichever chunk boundaries the bytes arrive in.
 */
export class RipgrepFilenameDecoder {
  private readonly decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  private pending = Buffer.alloc(0)
  private warnedSkippedName = false

  constructor(
    private readonly onError: (error: Error) => void = throwFilenameError,
    private readonly rejectBackslash = false
  ) {}

  /** Returns the complete names in `chunk`; a trailing partial name waits for the next chunk. */
  decode(chunk: Buffer | string): string | null {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    const end = bytes.lastIndexOf(0) + 1
    if (end === 0) {
      this.pending = Buffer.concat([this.pending, bytes])
      if (this.pending.length > FILE_INVENTORY_MAX_PATH_BYTES) {
        this.pending = Buffer.alloc(0)
        return this.fail(FILENAME_TOO_LONG)
      }
      return ''
    }
    const names =
      this.pending.length > 0
        ? Buffer.concat([this.pending, bytes.subarray(0, end)])
        : bytes.subarray(0, end)
    const pending = Buffer.from(bytes.subarray(end))
    // Why: chunk boundaries must not decide the cap; a name may span chunks, so the first completed
    // name can start in `pending`. A name wholly inside a chunk no larger than the cap cannot
    // exceed it, and callers may still pass larger buffers, so only those need the full scan.
    const completedNameOverLimit =
      bytes.length > FILE_INVENTORY_MAX_PATH_BYTES
        ? hasNameOverByteLimit(names, FILE_INVENTORY_MAX_PATH_BYTES)
        : names.indexOf(0) > FILE_INVENTORY_MAX_PATH_BYTES
    if (pending.length > FILE_INVENTORY_MAX_PATH_BYTES || completedNameOverLimit) {
      this.pending = Buffer.alloc(0)
      return this.fail(FILENAME_TOO_LONG)
    }
    this.pending = pending
    return this.accept(this.decodeNames(names))
  }

  /** Returns a final name that had no trailing NUL ('' when there is none). */
  finish(): string | null {
    const last = this.pending
    this.pending = Buffer.alloc(0)
    return this.accept(this.decodeNames(last))
  }

  private decodeNames(bytes: Buffer): string {
    try {
      return this.decoder.decode(bytes)
    } catch {
      // Only output with an invalid name pays for per-name checks; isUtf8 avoids a throw per name.
      const validNames: Buffer[] = []
      let start = 0
      while (start < bytes.length) {
        const end = bytes.indexOf(0, start) + 1 || bytes.length
        const name = bytes.subarray(start, end)
        if (isUtf8(name)) {
          validNames.push(name)
        } else {
          this.skipName(name)
        }
        start = end
      }
      return this.decoder.decode(Buffer.concat(validNames))
    }
  }

  private skipName(name: Buffer): void {
    if (!this.warnedSkippedName) {
      this.warnedSkippedName = true
      console.warn(
        '[ripgrep] skipped a filename that is not valid UTF-8:',
        JSON.stringify(name.toString('utf8').replace('\0', ''))
      )
    }
  }

  private accept(decoded: string): string | null {
    if (this.rejectBackslash && decoded.includes('\\')) {
      return this.fail(
        'WSL filenames containing a backslash cannot be opened through Windows paths'
      )
    }
    return decoded
  }

  private fail(message: string): null {
    this.onError(new RipgrepFilenameError(message))
    return null
  }
}

/** A block can hold many names, so a total length over the cap alone is not a violation. */
function hasNameOverByteLimit(names: Buffer, maxBytes: number): boolean {
  let start = 0
  while (start < names.length) {
    // Why: every complete name ends at a NUL; a missing final NUL treats the rest as one name.
    const nul = names.indexOf(0, start)
    const end = nul === -1 ? names.length : nul
    if (end - start > maxBytes) {
      return true
    }
    start = end + 1
  }
  return false
}

function throwFilenameError(error: Error): never {
  throw error
}
