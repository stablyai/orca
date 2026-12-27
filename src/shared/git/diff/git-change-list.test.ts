import { describe, expect, it } from 'vitest'
import { parseGitChangeList } from './git-change-list'
const raw = (status: string, ...paths: string[]): string =>
  `:100644 100644 abc def ${status}\0${paths.join('\0')}\0`

describe('Git change lists', () => {
  it('keeps executable changes on modifications and renames but not copies', () => {
    expect(
      parseGitChangeList(
        [
          ':100644 100755 abc abc M\0script\0',
          ':100755 100644 abc abc R100\0old\0new\0',
          ':100644 100755 abc abc C100\0source\0copy\0'
        ].join('')
      )
    ).toEqual([
      { path: 'script', status: 'modified', executableBitChange: 'added' },
      { path: 'new', oldPath: 'old', status: 'renamed', executableBitChange: 'removed' },
      { path: 'copy', oldPath: 'source', status: 'copied' }
    ])
  })

  it('reads compact NUL name/status records with literal paths and rename pairs', () => {
    const path = ':tab\tnewline\n"日本語" => file'
    const records = `M\0${path}\0R100\0old\0new\0C080\0source\0copy\0T\0type\0`
    expect(parseGitChangeList(records, 'name-status')).toEqual([
      { path, status: 'modified' },
      { path: 'new', oldPath: 'old', status: 'renamed' },
      { path: 'copy', oldPath: 'source', status: 'copied' },
      { path: 'type', status: 'modified' }
    ])
    expect(parseGitChangeList('', 'name-status')).toEqual([])
    expect(() => parseGitChangeList('R100\0old\0', 'name-status')).toThrow('Incomplete')
    expect(() => parseGitChangeList('invalid\0path\0', 'name-status')).toThrow('Invalid')
    expect(() => parseGitChangeList('M\0\0', 'name-status')).toThrow('Missing')
  })

  it('preserves delimiters, quotes, Unicode and rename markers in paths', () => {
    const name = ':tab\tnewline\n"日本語" => file'
    const oldPath = 'old\t\nfile'
    expect(
      parseGitChangeList(
        [
          raw('M', name),
          raw('R100', oldPath, 'new'),
          `2\t1\t${name}\0`,
          '0\t0\t\0old\t\nfile\0new\0'
        ].join('')
      )
    ).toEqual([
      { path: name, status: 'modified', added: 2, removed: 1 },
      { path: 'new', oldPath, status: 'renamed', added: 0, removed: 0 }
    ])
  })

  it('handles empty output and rejects truncated paths rather than partial changes', () => {
    expect(parseGitChangeList('')).toEqual([])
    expect(() => parseGitChangeList(':100644 100644 a b M\0unterminated')).toThrow('Incomplete')
    expect(() => parseGitChangeList(raw('R100', 'old'))).toThrow('Incomplete')
    expect(() => parseGitChangeList(':invalid\0name\0')).toThrow('Invalid')
  })
})
