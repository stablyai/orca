import { describe, expect, it } from 'vitest'
import type { GitStatusEntry } from '../git/status/git-status-types'
import {
  aggregateWorktreeSessionsUncommittedChanges,
  matchSessionUncommittedChanges,
  resolveWorktreeRelativePath
} from './session-uncommitted-changes'

describe('resolveWorktreeRelativePath', () => {
  it('resolves POSIX, Windows, relative, and WSL paths inside a worktree and rejects outside paths', () => {
    expect(resolveWorktreeRelativePath('/repo/main/src/app.tsx', '/repo/main')).toBe('src/app.tsx')
    expect(resolveWorktreeRelativePath('./src/app.tsx', '/repo/main')).toBe('src/app.tsx')
    expect(resolveWorktreeRelativePath('/other/repo/src/app.tsx', '/repo/main')).toBeNull()

    expect(resolveWorktreeRelativePath('C:\\work\\repo\\src\\App.tsx', 'c:\\work\\repo')).toBe(
      'src/App.tsx'
    )
    expect(resolveWorktreeRelativePath('src\\App.tsx', 'C:\\work\\repo')).toBe('src/App.tsx')

    expect(
      resolveWorktreeRelativePath(
        '/home/dev/orca/src/index.ts',
        '\\\\wsl.localhost\\Ubuntu\\home\\dev\\orca'
      )
    ).toBe('src/index.ts')
    expect(resolveWorktreeRelativePath('/mnt/c/work/repo/src/index.ts', 'C:\\work\\repo')).toBe(
      'src/index.ts'
    )
  })
})

describe('matchSessionUncommittedChanges', () => {
  const worktreePath = '/Users/dev/orca'

  it('intersects session edits with live git status, merges staged+unstaged entries, and clears when committed/stashed/reverted', () => {
    const dirtyEntries: GitStatusEntry[] = [
      { path: 'src/a.ts', status: 'modified', area: 'staged', added: 5, removed: 1 },
      { path: 'src/a.ts', status: 'modified', area: 'unstaged', added: 3, removed: 2 },
      { path: 'src/new.ts', status: 'untracked', area: 'untracked', added: 20, removed: 0 },
      { path: 'src/other-session.ts', status: 'modified', area: 'unstaged', added: 1, removed: 0 }
    ]

    const matched = matchSessionUncommittedChanges({
      editedFiles: [
        { path: '/Users/dev/orca/src/a.ts', editedAt: 2000 },
        { path: 'src/new.ts', editedAt: 3000 },
        { path: '/tmp/scratch.txt', editedAt: 3100 }
      ],
      worktreePath,
      gitStatusEntries: dirtyEntries
    })

    expect(matched).toEqual({
      count: 2,
      files: [
        {
          path: 'src/a.ts',
          status: 'modified',
          areas: ['staged', 'unstaged'],
          added: 8,
          removed: 3
        },
        { path: 'src/new.ts', status: 'untracked', areas: ['untracked'], added: 20, removed: 0 }
      ]
    })

    // Once committed, discarded, or stashed, git status drops those paths and the match clears.
    const cleared = matchSessionUncommittedChanges({
      editedFiles: [{ path: '/Users/dev/orca/src/a.ts', editedAt: 2000 }],
      worktreePath,
      gitStatusEntries: [{ path: 'src/other-session.ts', status: 'modified', area: 'unstaged' }]
    })
    expect(cleared).toBeNull()
  })

  it('does not re-highlight an old session whose edits were already observed clean before another session edited the same file', () => {
    const dirtyEntries: GitStatusEntry[] = [
      { path: 'src/shared.ts', status: 'modified', area: 'unstaged', added: 4, removed: 1 }
    ]

    // Session A edited src/shared.ts at t=1000, and was observed clean after commit.
    const sessionA = matchSessionUncommittedChanges({
      editedFiles: [{ path: 'src/shared.ts', editedAt: 1000 }],
      worktreePath,
      gitStatusEntries: dirtyEntries,
      observedCleanEditAtByPath: { 'src/shared.ts': 1000 }
    })
    expect(sessionA).toBeNull()

    // Session B edited src/shared.ts later at t=5000, so only Session B highlights.
    const sessionB = matchSessionUncommittedChanges({
      editedFiles: [{ path: 'src/shared.ts', editedAt: 5000 }],
      worktreePath,
      gitStatusEntries: dirtyEntries
    })
    expect(sessionB?.count).toBe(1)

    // If Session A edits src/shared.ts again at t=6000 > 1000, Session A highlights again.
    const sessionAReedited = matchSessionUncommittedChanges({
      editedFiles: [{ path: 'src/shared.ts', editedAt: 6000 }],
      worktreePath,
      gitStatusEntries: dirtyEntries,
      observedCleanEditAtByPath: { 'src/shared.ts': 1000 }
    })
    expect(sessionAReedited?.count).toBe(1)
  })

  it('matches case-insensitively on Windows roots and aggregates across worktree sessions without double-counting shared files', () => {
    const winRoot = 'C:\\Users\\dev\\orca'
    const dirtyEntries: GitStatusEntry[] = [
      { path: 'src/App.tsx', status: 'modified', area: 'unstaged', added: 2, removed: 1 },
      { path: 'src/Header.tsx', status: 'added', area: 'staged', added: 15, removed: 0 }
    ]
    const s1 = matchSessionUncommittedChanges({
      editedFiles: [{ path: 'c:\\users\\dev\\orca\\src\\app.tsx', editedAt: 1000 }],
      worktreePath: winRoot,
      gitStatusEntries: dirtyEntries
    })
    const s2 = matchSessionUncommittedChanges({
      editedFiles: [
        { path: 'src\\APP.tsx', editedAt: 2000 },
        { path: 'src\\Header.tsx', editedAt: 2000 }
      ],
      worktreePath: winRoot,
      gitStatusEntries: dirtyEntries
    })

    const summary = aggregateWorktreeSessionsUncommittedChanges([s1, s2, null], winRoot)
    expect(summary).toEqual({
      sessionCount: 2,
      fileCount: 2,
      files: [
        { path: 'src/App.tsx', status: 'modified', areas: ['unstaged'], added: 2, removed: 1 },
        { path: 'src/Header.tsx', status: 'added', areas: ['staged'], added: 15, removed: 0 }
      ]
    })
  })
})
