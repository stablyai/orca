import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { filesUnder, filesWithHits, readScannedFile } from './leak-scan-files'

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'leak-scan-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('leak scan files', () => {
  it('skips a listed file that is gone before it is read', () => {
    const dir = tempDir()
    writeFileSync(path.join(dir, 'kept.log'), 'made-up-hit')
    writeFileSync(path.join(dir, 'cache.tmp'), 'made-up-hit')
    const files = filesUnder(dir)
    expect(files).toHaveLength(2)

    // The app renames its cache file between the listing and the read.
    rmSync(path.join(dir, 'cache.tmp'))

    expect(readScannedFile(path.join(dir, 'cache.tmp'))).toBeNull()
    expect(filesWithHits(files, (text) => text.split('made-up-hit').length - 1)).toEqual([
      path.join(dir, 'kept.log')
    ])
  })

  it('skips a path whose folder became a file (ENOTDIR)', () => {
    const dir = tempDir()
    writeFileSync(path.join(dir, 'was-a-folder'), 'x')
    expect(readScannedFile(path.join(dir, 'was-a-folder', 'inner.log'))).toBeNull()
  })

  it('still fails on any other read error', () => {
    const dir = tempDir()
    mkdirSync(path.join(dir, 'a-folder'))
    expect(() => readScannedFile(path.join(dir, 'a-folder'))).toThrow(/EISDIR/)
  })

  it('fails when the folder to scan does not exist, so a wrong path never scans nothing', () => {
    expect(() => filesUnder(path.join(tempDir(), 'missing'))).toThrow(/ENOENT/)
  })
})
