import { closeSync, ftruncateSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NodeFileReadTooLargeError, readNodeFileSyncWithinLimit } from './node-bounded-file-reader'

vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof fs>())
}))

const tempDirectories: string[] = []

function createTempFile(content: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'orca-bounded-sync-read-'))
  tempDirectories.push(directory)
  const path = join(directory, 'input')
  writeFileSync(path, content)
  return path
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const directory of tempDirectories.splice(0)) {
    rmSync(directory, { recursive: true })
  }
})

describe('NodeFileReadTooLargeError', () => {
  it('prints a size past 1 GiB in GB instead of 1024.0MB', () => {
    expect(new NodeFileReadTooLargeError(1024 ** 3, 50 * 1024 ** 2).message).toBe(
      'File too large: 1.0 GB exceeds 50.0 MB limit'
    )
  })
})

describe('readNodeFileSyncWithinLimit', () => {
  it('rejects an oversized sparse file before allocating its declared size', () => {
    const path = createTempFile('')
    const descriptor = openSync(path, 'r+')
    ftruncateSync(descriptor, 1025)
    closeSync(descriptor)

    expect(() => readNodeFileSyncWithinLimit(path, 1024)).toThrow(NodeFileReadTooLargeError)
  })

  it('reads the full zero-size sysctl value when later reads return EOF', () => {
    const path = createTempFile('4096\n')
    const originalStat = fs.fstatSync
    vi.spyOn(fs, 'fstatSync').mockImplementation((...args) =>
      Object.assign(originalStat(...args), { size: 0 })
    )
    const originalRead = fs.readSync
    const read = vi
      .spyOn(fs, 'readSync')
      .mockImplementation((...args) => (read.mock.calls.length === 1 ? originalRead(...args) : 0))

    expect(readNodeFileSyncWithinLimit(path, 1024).buffer.toString('utf8')).toBe('4096\n')
  })
})

describe('regular file growth evidence', () => {
  it('refuses growth beyond the byte limit during a read', () => {
    const path = createTempFile('abcd')
    const original = fs.readSync
    const spy = vi.spyOn(fs, 'readSync').mockImplementation((...args) => {
      const bytes = original(...args)
      if (spy.mock.calls.length === 1) {
        fs.appendFileSync(path, 'x'.repeat(1024))
      }
      return bytes
    })
    expect(() => readNodeFileSyncWithinLimit(path, 1024, { regularFileOnly: true })).toThrow(
      NodeFileReadTooLargeError
    )
  })

  it('validates the opened descriptor when the path evidence changes', () => {
    const path = createTempFile('abcd')
    const original = fs.statSync
    vi.spyOn(fs, 'statSync').mockImplementation((...args) => {
      const evidence = original(...args)
      fs.unlinkSync(path)
      fs.mkdirSync(path)
      return evidence
    })
    expect(() => readNodeFileSyncWithinLimit(path, 1024, { regularFileOnly: true })).toThrow(
      'Expected a regular file'
    )
  })
})
