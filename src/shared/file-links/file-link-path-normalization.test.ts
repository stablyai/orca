import { describe, expect, it } from 'vitest'
import {
  joinAbsolutePath,
  normalizeAbsolutePath,
  resolveTildePath
} from './file-link-path-normalization'

describe('backslashes in file link paths', () => {
  it('keeps a POSIX backslash as a filename character', () => {
    expect(normalizeAbsolutePath('/home/a/report\\draft.txt')).toEqual({
      normalized: '/home/a/report\\draft.txt',
      comparisonKey: '/home/a/report\\draft.txt',
      rootKind: 'posix'
    })
    expect(normalizeAbsolutePath('/home/a/report\\..\\draft.txt')?.normalized).toBe(
      '/home/a/report\\..\\draft.txt'
    )
    expect(joinAbsolutePath('/home/a', 'report\\draft.txt')).toBe('/home/a/report\\draft.txt')
    expect(joinAbsolutePath('/home/a', '\\draft.txt')).toBe('/home/a/\\draft.txt')
  })

  it('infers a POSIX home whose user segment contains a backslash', () => {
    expect(resolveTildePath('~/report\\draft.txt', '/home/a/project')).toBe(
      '/home/a/report\\draft.txt'
    )
    expect(resolveTildePath('~/draft.txt', '/home/a\\b/project')).toBe('/home/a\\b/draft.txt')
  })

  it('still splits Windows drive paths on backslashes', () => {
    expect(normalizeAbsolutePath('C:\\Users\\a\\report\\..\\draft.txt')?.normalized).toBe(
      'C:/Users/a/draft.txt'
    )
    expect(joinAbsolutePath('C:\\Users\\a', 'report\\draft.txt')).toBe(
      'C:/Users/a/report/draft.txt'
    )
    expect(joinAbsolutePath('C:\\Users\\a', '\\draft.txt')).toBe('C:/Users/a/draft.txt')
    expect(resolveTildePath('~\\draft.txt', 'C:\\Users\\a\\project')).toBe('C:/Users/a/draft.txt')
  })

  it('still splits UNC paths on backslashes', () => {
    expect(normalizeAbsolutePath('\\\\server\\share\\report\\draft.txt')?.normalized).toBe(
      '//server/share/report/draft.txt'
    )
    expect(joinAbsolutePath('\\\\server\\share\\a', 'report\\..\\draft.txt')).toBe(
      '//server/share/a/draft.txt'
    )
  })
})
