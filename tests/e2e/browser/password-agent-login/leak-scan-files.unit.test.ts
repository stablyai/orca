import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { fileHasHit, filesUnder, filesWithHits } from './leak-scan-files'

const HIT = 'made-up-hit'
const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'leak-scan-'))
  dirs.push(dir)
  return dir
}

const countHits = (text: string): number => text.split(HIT).length - 1

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('leak scan files', () => {
  it('skips a listed file that is gone before it is read', () => {
    const dir = tempDir()
    writeFileSync(path.join(dir, 'kept.log'), HIT)
    writeFileSync(path.join(dir, 'cache.tmp'), HIT)
    const files = filesUnder(dir)
    expect(files).toHaveLength(2)

    // The app renames its cache file between the listing and the read.
    rmSync(path.join(dir, 'cache.tmp'))

    expect(fileHasHit(path.join(dir, 'cache.tmp'), countHits)).toBe(false)
    expect(filesWithHits(files, countHits)).toEqual([path.join(dir, 'kept.log')])
  })

  it('skips a path whose folder became a file (ENOTDIR)', () => {
    const dir = tempDir()
    writeFileSync(path.join(dir, 'was-a-folder'), 'x')
    expect(fileHasHit(path.join(dir, 'was-a-folder', 'inner.log'), countHits)).toBe(false)
  })

  it('still fails on any other read error', () => {
    const dir = tempDir()
    mkdirSync(path.join(dir, 'a-folder'))
    expect(() => fileHasHit(path.join(dir, 'a-folder'), countHits)).toThrow(/EISDIR/)
  })

  it('fails when the folder to scan does not exist, so a wrong path never scans nothing', () => {
    expect(() => filesUnder(path.join(tempDir(), 'missing'))).toThrow(/ENOENT/)
  })

  it('scans a log of 50 MiB or more, not only small files', () => {
    const dir = tempDir()
    const big = path.join(dir, 'main.log')
    // A sparse file: 60 MiB long, the hit near its end.
    const fd = openSync(big, 'w')
    writeSync(fd, HIT, 55 * 1024 * 1024)
    writeSync(fd, '\n', 60 * 1024 * 1024)
    closeSync(fd)
    expect(filesUnder(dir)).toEqual([big])
    expect(filesWithHits([big], countHits)).toEqual([big])
  })

  it('finds a hit that crosses from one read into the next', () => {
    const dir = tempDir()
    const chunk = { bytes: 16, overlap: HIT.length }
    const crossing = path.join(dir, 'crossing.log')
    writeFileSync(crossing, `${'x'.repeat(10)}${HIT}${'y'.repeat(40)}`)
    const clean = path.join(dir, 'clean.log')
    writeFileSync(clean, `${'x'.repeat(10)}made-up-hi${'y'.repeat(40)}`)
    expect(filesWithHits([crossing, clean], countHits, chunk)).toEqual([crossing])
  })
})
