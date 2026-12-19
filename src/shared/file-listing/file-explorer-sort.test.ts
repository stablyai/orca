import { describe, expect, it } from 'vitest'
import {
  compareExplorerEntries,
  DEFAULT_FILE_EXPLORER_SORT_ORDER,
  sanitizeFileExplorerSortOrder,
  sortExplorerEntries,
  type FileExplorerSortOrder,
  type SortableExplorerEntry
} from './file-explorer-sort'

const ENTRIES: readonly SortableExplorerEntry[] = [
  { name: 'src', isDirectory: true, mtimeMs: 2_000, birthtimeMs: 1_000 },
  { name: 'docs', isDirectory: true, mtimeMs: 5_000, birthtimeMs: 4_000 },
  { name: 'file10.ts', isDirectory: false, mtimeMs: 1_000, birthtimeMs: 900 },
  { name: 'file2.ts', isDirectory: false, mtimeMs: 6_000, birthtimeMs: 500 },
  { name: 'README.md', isDirectory: false, mtimeMs: 3_000, birthtimeMs: 3_000 },
  { name: '.gitignore', isDirectory: false, mtimeMs: 4_000, birthtimeMs: 0 }
]

describe('file-explorer-sort', () => {
  it('returns the original array untouched for the default sort order', () => {
    const out = sortExplorerEntries(ENTRIES, DEFAULT_FILE_EXPLORER_SORT_ORDER)
    expect(out).toBe(ENTRIES)
  })

  it('sorts by name descending with folders first and natural numeric order', () => {
    const order: FileExplorerSortOrder = { by: 'name', direction: 'desc', foldersFirst: true }
    expect(sortExplorerEntries(ENTRIES, order).map((e) => e.name)).toEqual([
      'src',
      'docs',
      'README.md',
      'file10.ts',
      'file2.ts',
      '.gitignore'
    ])
  })

  it('sorts by modified time newest first and places entries without timestamps last', () => {
    const withMissing: SortableExplorerEntry[] = [
      ...ENTRIES,
      { name: 'unknown.txt', isDirectory: false }
    ]
    const order: FileExplorerSortOrder = { by: 'modified', direction: 'desc', foldersFirst: true }
    expect(sortExplorerEntries(withMissing, order).map((e) => e.name)).toEqual([
      'docs',
      'src',
      'file2.ts',
      '.gitignore',
      'README.md',
      'file10.ts',
      'unknown.txt'
    ])
  })

  it('interleaves folders and files by modified time when foldersFirst is false', () => {
    const order: FileExplorerSortOrder = { by: 'modified', direction: 'desc', foldersFirst: false }
    expect(sortExplorerEntries(ENTRIES, order).map((e) => e.name)).toEqual([
      'file2.ts',
      'docs',
      '.gitignore',
      'README.md',
      'src',
      'file10.ts'
    ])
  })

  it('sorts by created time and falls back to mtimeMs when birthtimeMs is 0 or absent', () => {
    const order: FileExplorerSortOrder = { by: 'created', direction: 'desc', foldersFirst: true }
    expect(sortExplorerEntries(ENTRIES, order).map((e) => e.name)).toEqual([
      'docs',
      'src',
      '.gitignore',
      'README.md',
      'file10.ts',
      'file2.ts'
    ])
  })

  it('sorts by file extension type treating leading dotfiles as extensionless', () => {
    const order: FileExplorerSortOrder = { by: 'type', direction: 'asc', foldersFirst: true }
    expect(sortExplorerEntries(ENTRIES, order).map((e) => e.name)).toEqual([
      'docs',
      'src',
      '.gitignore',
      'README.md',
      'file2.ts',
      'file10.ts'
    ])
  })

  it('is antisymmetric across equal timestamps', () => {
    const a: SortableExplorerEntry = { name: 'a.txt', isDirectory: false, mtimeMs: 1_000 }
    const b: SortableExplorerEntry = { name: 'b.txt', isDirectory: false, mtimeMs: 1_000 }
    const order: FileExplorerSortOrder = { by: 'modified', direction: 'desc', foldersFirst: true }
    expect(compareExplorerEntries(a, b, order)).toBeLessThan(0)
    expect(compareExplorerEntries(b, a, order)).toBeGreaterThan(0)
  })

  it('sanitizes malformed stored sort preferences safely', () => {
    expect(sanitizeFileExplorerSortOrder(null)).toEqual(DEFAULT_FILE_EXPLORER_SORT_ORDER)
    expect(sanitizeFileExplorerSortOrder({ by: 'invalid', direction: 'up' })).toEqual(
      DEFAULT_FILE_EXPLORER_SORT_ORDER
    )
    expect(sanitizeFileExplorerSortOrder({ by: 'modified' })).toEqual({
      by: 'modified',
      direction: 'desc',
      foldersFirst: true
    })
    expect(
      sanitizeFileExplorerSortOrder({ by: 'type', direction: 'desc', foldersFirst: false })
    ).toEqual({
      by: 'type',
      direction: 'desc',
      foldersFirst: false
    })
  })
})
