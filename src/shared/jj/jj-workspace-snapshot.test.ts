import { describe, expect, it } from 'vitest'
import {
  capJjSnapshotRows,
  isJjWorkspaceRelativePath,
  JJ_SNAPSHOT_MAX_CHANGES,
  JJ_SNAPSHOT_MAX_PATH_CHARS,
  parseJjSnapshotChanges,
  parseJjSnapshotCommits
} from './jj-workspace-snapshot'

describe('parseJjSnapshotChanges', () => {
  it('keeps path bytes as jj wrote them and the source only for renames and copies', () => {
    const stdout = [
      '{"path":"a.txt","status":"modified","sourcePath":"a.txt","sourceType":"file","targetType":"file"}',
      '{"path":"d/new \\"x\\".txt","status":"renamed","sourcePath":"d/b\\\\c.txt","sourceType":"file","targetType":"file"}',
      '{"path":"link","status":"added","sourcePath":"link","sourceType":"","targetType":"symlink"}',
      '{"path":"sub","status":"removed","sourcePath":"sub","sourceType":"git-submodule","targetType":""}',
      ''
    ].join('\n')
    expect(parseJjSnapshotChanges(stdout)).toEqual([
      { path: 'a.txt', status: 'modified', sourceType: 'file', targetType: 'file' },
      {
        path: 'd/new "x".txt',
        status: 'renamed',
        sourcePath: 'd/b\\c.txt',
        sourceType: 'file',
        targetType: 'file'
      },
      { path: 'link', status: 'added', sourceType: 'absent', targetType: 'symlink' },
      { path: 'sub', status: 'removed', sourceType: 'other', targetType: 'absent' }
    ])
  })

  it('rejects the whole listing on an unknown status, an escaping path or a non-JSON line', () => {
    const row = (path: string, status: string): string =>
      `${JSON.stringify({ path, status, sourcePath: path, sourceType: 'file', targetType: 'file' })}\n`
    expect(parseJjSnapshotChanges(row('a', 'typechange'))).toBeNull()
    expect(parseJjSnapshotChanges(row('../a', 'modified'))).toBeNull()
    expect(parseJjSnapshotChanges('M a.txt\n')).toBeNull()
    expect(parseJjSnapshotChanges('')).toEqual([])
  })
})

describe('isJjWorkspaceRelativePath', () => {
  it('accepts jj paths, including a literal backslash, and rejects anything that could leave the workspace', () => {
    for (const path of ['a.txt', 'dir/a b.txt', 'd/b\\c.txt', '-leading-dash', '..hidden']) {
      expect(isJjWorkspaceRelativePath(path), path).toBe(true)
    }
    for (const path of ['', '/abs', '../a', 'a/../b', 'a//b', './a', 'a/', 'a\0b']) {
      expect(isJjWorkspaceRelativePath(path), JSON.stringify(path)).toBe(false)
    }
  })
})

describe('parseJjSnapshotCommits', () => {
  it('reads commit rows and rejects rows missing a field or with a malformed commit id', () => {
    const commitId = 'ab12'.repeat(10)
    const row =
      `{"current":true,"changeId":"kz","commitId":"${commitId}","description":"wip","empty":false,` +
      '"conflict":true,"bookmarks":["topic"],"parents":["cd34","ef56"],"conflictedPaths":["dir/a.txt"]}'
    expect(parseJjSnapshotCommits(`${row}\n`)).toEqual([
      {
        isWorkingCopy: true,
        changeId: 'kz',
        commitId,
        description: 'wip',
        isEmpty: false,
        hasConflict: true,
        bookmarks: ['topic'],
        parentCommitIds: ['cd34', 'ef56'],
        conflictedPaths: ['dir/a.txt']
      }
    ])
    expect(parseJjSnapshotCommits(row.replace('"empty":false,', ''))).toBeNull()
    expect(parseJjSnapshotCommits(row.replace(commitId, '--config=x'))).toBeNull()
  })
})

describe('capJjSnapshotRows', () => {
  it('cuts whole rows at the row limit and at the character budget, and says so', () => {
    const short = Array.from({ length: JJ_SNAPSHOT_MAX_CHANGES + 5 }, (_, index) => `f${index}`)
    expect(capJjSnapshotRows(short, (path) => path.length)).toMatchObject({ truncated: true })
    expect(capJjSnapshotRows(short, (path) => path.length).rows).toHaveLength(
      JJ_SNAPSHOT_MAX_CHANGES
    )

    const long = ['a'.repeat(JJ_SNAPSHOT_MAX_PATH_CHARS - 1), 'bb', 'c']
    expect(capJjSnapshotRows(long, (path) => path.length)).toEqual({
      rows: [long[0]],
      truncated: true
    })
    expect(capJjSnapshotRows(['a', 'b'], (path) => path.length)).toEqual({
      rows: ['a', 'b'],
      truncated: false
    })
  })
})
