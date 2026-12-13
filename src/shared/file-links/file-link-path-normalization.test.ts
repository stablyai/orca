import { describe, expect, it } from 'vitest'
import {
  joinAbsolutePath,
  normalizeAbsolutePath,
  resolveTildePath
} from './file-link-path-normalization'

describe('file link path normalization', () => {
  it('keeps a literal backslash in a POSIX file name', () => {
    expect(normalizeAbsolutePath('/home/alice/report\\draft.txt')).toEqual({
      normalized: '/home/alice/report\\draft.txt',
      comparisonKey: '/home/alice/report\\draft.txt',
      rootKind: 'posix'
    })
  })

  it('still folds separators in Windows drive and UNC spellings', () => {
    expect(normalizeAbsolutePath('C:\\Users\\alice\\report\\draft.txt')?.normalized).toBe(
      'C:/Users/alice/report/draft.txt'
    )
    expect(normalizeAbsolutePath('//server/share/report\\draft.txt')?.normalized).toBe(
      '//server/share/report/draft.txt'
    )
  })

  it('joins a POSIX relative name that starts with a literal backslash under the base', () => {
    expect(joinAbsolutePath('/home/alice', '\\draft.txt')).toBe('/home/alice/\\draft.txt')
    expect(joinAbsolutePath('C:\\Users\\alice', '\\draft.txt')).toBe('C:/Users/alice/draft.txt')
  })

  it('resolves ~ against a POSIX home whose own name contains a backslash', () => {
    expect(resolveTildePath('~/notes/today.md', '/home/alice\\work/project')).toBe(
      '/home/alice\\work/notes/today.md'
    )
    expect(resolveTildePath('~\\draft.txt', '/home/alice\\work/project')).toBe(
      '/home/alice\\work/\\draft.txt'
    )
  })

  it('keeps Windows tilde joins on Windows separators', () => {
    expect(resolveTildePath('~\\notes\\today.md', 'C:\\Users\\alice\\work')).toBe(
      'C:/Users/alice/notes/today.md'
    )
    expect(resolveTildePath('~/notes/today.md', 'C:\\Users\\alice\\work')).toBe(
      'C:/Users/alice/notes/today.md'
    )
  })

  it('still resolves parent segments in both flavors', () => {
    expect(normalizeAbsolutePath('/home/a/../b')?.normalized).toBe('/home/b')
    expect(normalizeAbsolutePath('C:\\a\\..\\b')?.normalized).toBe('C:/b')
  })
})
