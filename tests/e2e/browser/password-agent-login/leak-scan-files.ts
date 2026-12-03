// Lists and reads the files the e2e leak scans search for a made-up secret. The app keeps writing
// while a scan runs (an image cache renames its `.tmp` files, for example), so a file or folder that
// is gone between the listing and the read is skipped. Any other read error still fails the scan.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

const MAX_SCANNED_BYTES = 50 * 1024 * 1024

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
    } else if (stat?.isFile() && stat.size < MAX_SCANNED_BYTES) {
      out.push(full)
    }
  }
  return out
}

/** The file as latin1 text, or null when it was removed or renamed after it was listed. */
export function readScannedFile(file: string): string | null {
  try {
    return readFileSync(file).toString('latin1')
  } catch (error) {
    if (isGone(error)) {
      return null
    }
    throw error
  }
}

/** The listed files that still exist and hold at least one hit by `count`. */
export function filesWithHits(files: readonly string[], count: (text: string) => number): string[] {
  return files.filter((file) => {
    const text = readScannedFile(file)
    return text !== null && count(text) > 0
  })
}
