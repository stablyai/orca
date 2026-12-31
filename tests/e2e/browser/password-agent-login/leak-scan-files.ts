// Lists and reads the files the e2e leak scans search for a made-up secret. The app keeps writing
// while a scan runs (an image cache renames its `.tmp` files, for example), so a file or folder that
// is gone between the listing and the read is skipped. Any other read error still fails the scan.
import { closeSync, openSync, readSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

/** How much of a file is read at a time, and how much of each read is read again with the next. */
export type ScanChunk = { bytes: number; overlap: number }

// The overlap is longer than any made-up secret, so one that crosses two reads is whole in one.
const SCAN_CHUNK: ScanChunk = { bytes: 8 * 1024 * 1024, overlap: 4096 }

function isGone(error: unknown): boolean {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** Every file under `dir`. `dir` itself must exist; a folder under it removed mid-walk is skipped. */
export function filesUnder(dir: string): string[] {
  return walk(dir, true)
}

function walk(dir: string, root: boolean): string[] {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch (error) {
    if (!root && isGone(error)) {
      return []
    }
    throw error
  }
  const out: string[] = []
  for (const name of names) {
    const full = path.join(dir, name)
    const stat = statSync(full, { throwIfNoEntry: false })
    if (stat?.isDirectory()) {
      out.push(...walk(full, false))
    } else if (stat?.isFile()) {
      out.push(full)
    }
  }
  return out
}

/**
 * Whether `count` finds a hit in the file, read as latin1 text a chunk at a time so a large log is
 * scanned too. False when the file was removed or renamed after it was listed.
 */
export function fileHasHit(
  file: string,
  count: (text: string) => number,
  chunk: ScanChunk = SCAN_CHUNK
): boolean {
  let fd: number
  try {
    fd = openSync(file, 'r')
  } catch (error) {
    if (isGone(error)) {
      return false
    }
    throw error
  }
  try {
    const buffer = Buffer.alloc(chunk.overlap + chunk.bytes)
    let kept = 0
    for (let position = 0; ;) {
      const read = readSync(fd, buffer, kept, chunk.bytes, position)
      if (read === 0) {
        return false
      }
      const end = kept + read
      if (count(buffer.toString('latin1', 0, end)) > 0) {
        return true
      }
      position += read
      kept = Math.min(chunk.overlap, end)
      buffer.copy(buffer, 0, end - kept, end)
    }
  } finally {
    closeSync(fd)
  }
}

/** The listed files that still exist and hold at least one hit by `count`. */
export function filesWithHits(
  files: readonly string[],
  count: (text: string) => number,
  chunk: ScanChunk = SCAN_CHUNK
): string[] {
  return files.filter((file) => fileHasHit(file, count, chunk))
}
