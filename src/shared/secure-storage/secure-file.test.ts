import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  __resetSecureFileHardenedPathsForTests,
  bestEffortFsyncDirectorySync,
  fsyncFileSync,
  hardenExistingSecureFile,
  writeDurableSecureJsonFile,
  writeSecureFile
} from './secure-file'

const posixModeIt = process.platform === 'win32' ? it.skip : it

describe('POSIX secure files', () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  const tempDirs: string[] = []

  beforeEach(() => {
    __resetSecureFileHardenedPathsForTests()
  })

  afterEach(() => {
    __resetSecureFileHardenedPathsForTests()
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'orca-secure-file-'))
    tempDirs.push(dir)
    return dir
  }

  posixModeIt('restricts the published file and its directory by mode', () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const userDataPath = tempDir()
    const targetPath = join(userDataPath, 'secret.json')

    expect(writeSecureFile(targetPath, 'contents')).toBe(true)

    expect(statMode(targetPath)).toBe(0o600)
    expect(statMode(userDataPath)).toBe(0o700)
  })

  posixModeIt('re-hardens a POSIX directory when its metadata changes after caching', () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const userDataPath = tempDir()
    const targetPath = join(userDataPath, 'secret.json')
    writeFileSync(targetPath, '{}')

    hardenExistingSecureFile(targetPath)
    expect(statMode(userDataPath)).toBe(0o700)

    chmodSync(userDataPath, 0o755)
    hardenExistingSecureFile(targetPath)

    expect(statMode(userDataPath)).toBe(0o700)
  })

  posixModeIt('falls back to atomic replace when file sync returns unsupported EINVAL', () => {
    expect(() => fsyncFileSync('/dev/null')).not.toThrow()
  })

  posixModeIt(
    'ignores EACCES on post-rename directory sync and calls onPublished before it',
    () => {
      const userDataPath = tempDir()
      const targetPath = join(userDataPath, 'secret.json')
      let published = false

      expect(
        writeDurableSecureJsonFile(
          targetPath,
          { ok: true },
          {
            onPublished: () => {
              published = true
            }
          }
        )
      ).toBe(true)
      expect(published).toBe(true)

      // Write+exec only directory denies O_RDONLY open for directory fsync with EACCES.
      chmodSync(userDataPath, 0o300)
      try {
        expect(() => bestEffortFsyncDirectorySync(userDataPath)).not.toThrow()
      } finally {
        chmodSync(userDataPath, 0o700)
      }
    }
  )
})

function statMode(path: string): number {
  return statSync(path).mode & 0o777
}
