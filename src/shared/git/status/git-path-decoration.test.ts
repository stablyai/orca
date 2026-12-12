import { describe, expect, it } from 'vitest'
import {
  buildFolderStatusMap,
  buildStatusMap,
  getPathDecoration,
  listedPathSpelling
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
