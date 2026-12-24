import { describe, expect, it } from 'vitest'
import { copyNameCandidate, deconflictCopyName } from './import-copy-name'

describe('copyNameCandidate', () => {
  it('shortens a multibyte stem to keep the copy within 255 UTF-8 bytes', () => {
    expect(copyNameCandidate(`${'한'.repeat(83)}x.txt`, 1)).toBe(`${'한'.repeat(82)} copy.txt`)
  })

  it('clamps the whole name when an oversized extension leaves no room for the stem', () => {
    const originalName = `a.${'x'.repeat(252)}`

    expect(copyNameCandidate(originalName, 1)).toBe(`a.${'x'.repeat(248)} copy`)
    expect(copyNameCandidate(originalName, 2)).toBe(`a.${'x'.repeat(246)} copy 2`)
  })

  it('keeps a name already over 255 bytes whole when it fits in 255 characters', () => {
    expect(copyNameCandidate(`${'한'.repeat(170)}.txt`, 1)).toBe(`${'한'.repeat(170)} copy.txt`)
  })
})

describe('copyNameCandidate names', () => {
  it.each([
    { name: 'a.txt', copy: 1, isDirectory: false, expected: 'a copy.txt' },
    { name: 'a.txt', copy: 2, isDirectory: false, expected: 'a copy 2.txt' },
    { name: '.env', copy: 1, isDirectory: false, expected: '.env copy' },
    { name: 'release.v2', copy: 1, isDirectory: false, expected: 'release copy.v2' },
    { name: 'assets', copy: 1, isDirectory: true, expected: 'assets copy' },
    { name: '.config', copy: 1, isDirectory: true, expected: '.config copy' },
    { name: 'release.v2', copy: 1, isDirectory: true, expected: 'release.v2 copy' },
    { name: 'release.v2', copy: 3, isDirectory: true, expected: 'release.v2 copy 3' },
    { name: 'App.xcodeproj', copy: 1, isDirectory: true, expected: 'App copy.xcodeproj' }
  ])('$name copy $copy (directory: $isDirectory) is $expected', (row) => {
    expect(copyNameCandidate(row.name, row.copy, { isDirectory: row.isDirectory })).toBe(
      row.expected
    )
  })

  it('keeps a long folder name with dots within 255 UTF-8 bytes', () => {
    const name = `${'한'.repeat(80)}.v2`
    const copy = copyNameCandidate(name, 1, { isDirectory: true })

    expect(Buffer.byteLength(copy)).toBeLessThanOrEqual(255)
    expect(copy.endsWith(' copy')).toBe(true)
  })
})

describe('deconflictCopyName', () => {
  it('puts a folder suffix at the end and a file suffix before the extension', async () => {
    const taken = new Set(['release.v2', 'release.v2 copy', 'release copy.v2'])
    const isTaken = async (name: string) => taken.has(name)

    await expect(deconflictCopyName('release.v2', isTaken, { isDirectory: true })).resolves.toBe(
      'release.v2 copy 2'
    )
    await expect(deconflictCopyName('release.v2', isTaken)).resolves.toBe('release copy 2.v2')
  })
})
