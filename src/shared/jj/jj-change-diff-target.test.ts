import { describe, expect, it } from 'vitest'
import { jjChangeDiffBlocker, jjChangeDiffTarget } from './jj-change-diff-target'
import type {
  JjSnapshotChange,
  JjSnapshotCommit,
  JjWorkspaceSnapshot
} from './jj-workspace-snapshot'

const commit = (commitId: string, hasConflict = false): JjSnapshotCommit => ({
  changeId: `change-${commitId[0]}`,
  commitId,
  description: '',
  isEmpty: false,
  hasConflict,
  bookmarks: [],
  parentCommitIds: []
})

function snapshot(overrides: Partial<JjWorkspaceSnapshot> = {}): JjWorkspaceSnapshot {
  return {
    operationId: 'op',
    workingCopy: commit('a'.repeat(40)),
    parents: [commit('b'.repeat(40))],
    changes: [],
    changesTruncated: false,
    conflictedPaths: [],
    conflictedPathsTruncated: false,
    ...overrides
  }
}

const file = (overrides: Partial<JjSnapshotChange> = {}): JjSnapshotChange => ({
  path: 'src/a.ts',
  status: 'modified',
  sourceType: 'file',
  targetType: 'file',
  ...overrides
})

describe('jjChangeDiffTarget', () => {
  it('names the two Git commits and maps jj statuses onto a commit-diff entry', () => {
    expect(jjChangeDiffTarget(snapshot(), file())).toEqual({
      entry: { path: 'src/a.ts', status: 'modified' },
      commitOid: 'a'.repeat(40),
      parentOid: 'b'.repeat(40)
    })
    expect(
      jjChangeDiffTarget(snapshot(), file({ status: 'removed', targetType: 'absent' }))?.entry
    ).toEqual({ path: 'src/a.ts', status: 'deleted' })
    expect(
      jjChangeDiffTarget(snapshot(), file({ status: 'renamed', sourcePath: 'src/old.ts' }))?.entry
    ).toEqual({ path: 'src/a.ts', status: 'renamed', oldPath: 'src/old.ts' })
  })

  it("has no parent commit when the parent is jj's root", () => {
    const rooted = snapshot({ parents: [commit('0'.repeat(40))] })
    expect(
      jjChangeDiffTarget(rooted, file({ status: 'added', sourceType: 'absent' }))
    ).toMatchObject({ parentOid: null })
  })
})

describe('jjChangeDiffBlocker', () => {
  it('refuses anything whose Git blobs are not the file contents', () => {
    const merge = snapshot({ parents: [commit('b'.repeat(40)), commit('c'.repeat(40))] })
    expect(jjChangeDiffBlocker(merge, file())).toBe('merge-working-copy')
    expect(jjChangeDiffBlocker(snapshot(), file({ targetType: 'conflict' }))).toBe('conflict')
    expect(jjChangeDiffBlocker(snapshot(), file({ sourceType: 'conflict' }))).toBe('conflict')
    expect(jjChangeDiffBlocker(snapshot(), file({ targetType: 'symlink' }))).toBe(
      'not-regular-file'
    )
    expect(jjChangeDiffBlocker(snapshot(), file({ sourceType: 'other' }))).toBe('not-regular-file')
    expect(jjChangeDiffBlocker(snapshot(), file({ path: 'src/b\\c.ts' }))).toBe('unsupported-path')
    expect(
      jjChangeDiffBlocker(snapshot(), file({ status: 'renamed', sourcePath: 'src/b\\c.ts' }))
    ).toBe('unsupported-path')
    expect(jjChangeDiffBlocker(snapshot(), file())).toBeNull()
  })

  it('cannot diff a drive-shaped path the diff route rejects, on either side of a rename', () => {
    expect(jjChangeDiffBlocker(snapshot(), file({ path: 'C:/notes.txt' }))).toBe('unsupported-path')
    expect(
      jjChangeDiffBlocker(snapshot(), file({ path: 'notes.txt', sourcePath: 'd:/notes.txt' }))
    ).toBe('unsupported-path')
    expect(jjChangeDiffBlocker(snapshot(), file({ path: 'src/a.ts' }))).toBeNull()
  })

  it('shows no file of a comparison whose working copy or parent is conflicted', () => {
    const conflictedChild = snapshot({ workingCopy: commit('a'.repeat(40), true) })
    const resolvedChild = snapshot({ parents: [commit('b'.repeat(40), true)] })
    for (const path of ['src/unrelated.ts', 'JJ-CONFLICT-README', '.jjconflict-base-0/a.ts']) {
      expect(jjChangeDiffBlocker(conflictedChild, file({ path })), path).toBe('conflict')
      expect(jjChangeDiffBlocker(resolvedChild, file({ path })), path).toBe('conflict')
    }
  })
})
