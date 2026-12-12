import { describe, expect, it, vi } from 'vitest'
import {
  buildFolderStatusMap,
  buildStatusMap,
  getPathDecoration,
  countPathSpellings,
  listedPathSpelling,
  pathSpellingMatcher
} from './git-path-decoration'
import type { GitFileStatus } from './git-status-types'

describe('git path decoration for decomposed names', () => {
  it('matches a decomposed (NFD) listed name to the composed (NFC) path Git reports', () => {
    const entries: { path: string; status: GitFileStatus }[] = [
      { path: '회의/회의록.md', status: 'modified' }
    ]
    expect(getPathDecoration(buildStatusMap(entries), '회의/회의록.md'.normalize('NFD'))).toBe(
      'modified'
    )
    expect(getPathDecoration(buildFolderStatusMap(entries), '회의'.normalize('NFD'))).toBe(
      'modified'
    )
  })

  it('prefers the listed key over its composed twin on byte-exact hosts', () => {
    const decomposed = 'café.txt'.normalize('NFD')
    const statuses = buildStatusMap([
      { path: 'café.txt', status: 'modified' },
      { path: decomposed, status: 'untracked' }
    ])
    expect(getPathDecoration(statuses, decomposed)).toBe('untracked')
  })
})

describe('git path decoration for backslash names', () => {
  it('keeps a backslash as part of a POSIX file name', () => {
    const entries: { path: string; status: GitFileStatus }[] = [
      { path: 'docs\\guide.md', status: 'untracked' }
    ]
    expect(getPathDecoration(buildStatusMap(entries), 'docs\\guide.md')).toBe('untracked')
    expect(getPathDecoration(buildFolderStatusMap(entries), 'docs')).toBeNull()
  })
})

describe('listed path spelling', () => {
  const composed = 'café.txt'.normalize('NFC')
  const decomposed = composed.normalize('NFD')
  const listedIn = (paths: string[]) => (path: string) => paths.includes(path)

  it('finds the other spelling only where the host reads both as one file', () => {
    expect(listedPathSpelling(decomposed, listedIn([composed]), () => true)).toBe(composed)
    expect(listedPathSpelling(composed, listedIn([decomposed]), () => true)).toBe(decomposed)
    expect(listedPathSpelling(decomposed, listedIn([composed]), () => false)).toBe(decomposed)
  })

  it('keeps the given spelling when it is listed beside its twin', () => {
    expect(listedPathSpelling(decomposed, listedIn([composed, decomposed]), () => true)).toBe(
      decomposed
    )
  })
})

describe('path spelling matcher', () => {
  const composed = '카페/café.md'.normalize('NFC')
  const decomposed = composed.normalize('NFD')

  it('matches the twin spelling only where the host reads both as one file', () => {
    for (const folds of [true, false]) {
      const hostFolds = () => folds
      expect(pathSpellingMatcher(composed, hostFolds)(decomposed)).toBe(folds)
      expect(pathSpellingMatcher(decomposed, hostFolds)(composed)).toBe(folds)
      expect(pathSpellingMatcher(composed, hostFolds)(composed)).toBe(true)
      expect(pathSpellingMatcher(composed, hostFolds)('카페/other.md')).toBe(false)
    }
  })

  it('keeps ASCII targets byte-exact without asking the host', () => {
    const hostFolds = vi.fn(() => true)
    const matches = pathSpellingMatcher('src/a.ts', hostFolds)
    expect(matches('src/a.ts')).toBe(true)
    expect(matches('src/b.ts')).toBe(false)
    expect(matches(decomposed)).toBe(false)
    expect(hostFolds).not.toHaveBeenCalled()
  })
})

describe('path spelling counts', () => {
  const composed = '카페/café.md'.normalize('NFC')
  const decomposed = composed.normalize('NFD')

  it('totals both spellings only where the host reads them as one file', () => {
    const paths = [composed, decomposed, decomposed, 'a.ts']
    const folded = countPathSpellings(paths, () => true)
    expect(folded(composed)).toBe(3)
    expect(folded(decomposed)).toBe(3)
    expect(folded('a.ts')).toBe(1)
    const exact = countPathSpellings(paths, () => false)
    expect(exact(composed)).toBe(1)
    expect(exact(decomposed)).toBe(2)
  })

  it('looks up ASCII-only notes without asking the host', () => {
    const hostFolds = vi.fn(() => true)
    const count = countPathSpellings(['a.ts', 'a.ts'], hostFolds)
    expect(count('a.ts')).toBe(2)
    expect(count(decomposed)).toBe(0)
    expect(hostFolds).not.toHaveBeenCalled()
  })
})
