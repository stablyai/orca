import { describe, expect, it } from 'vitest'
import {
  getInitialTaskRepoSelection,
  getTaskProjectPickerGroups,
  normalizeTaskRepoSelection
} from './task-repo-selection'

describe('task repo selection', () => {
  it('uses the visible checkout when a saved project selection points to a hidden moved folder', () => {
    const repos = [
      {
        id: 'old',
        kind: 'git' as const,
        addedAt: 1,
        hiddenAt: 2,
        gitRemoteIdentity: {
          canonicalKey: 'github.com/example/project',
          remoteName: 'origin',
          remoteUrl: 'https://github.com/example/project.git'
        }
      },
      {
        id: 'new',
        kind: 'git' as const,
        addedAt: 3,
        gitRemoteIdentity: {
          canonicalKey: 'github.com/example/project',
          remoteName: 'origin',
          remoteUrl: 'https://github.com/example/project.git'
        }
      }
    ]

    expect([...getInitialTaskRepoSelection(repos, undefined, ['old'])]).toEqual(['new'])
    expect([...getInitialTaskRepoSelection(repos, undefined, null)]).toEqual(['new'])
    expect(getTaskProjectPickerGroups(repos)[0]?.repo.id).toBe('new')
  })

  it('keeps an explicitly selected hidden checkout during live pruning', () => {
    const repos = [
      {
        id: 'hidden',
        kind: 'git' as const,
        hiddenAt: 2,
        gitRemoteIdentity: {
          canonicalKey: 'github.com/example/project-a',
          remoteName: 'origin',
          remoteUrl: 'https://github.com/example/project-a.git'
        }
      },
      {
        id: 'visible',
        kind: 'git' as const,
        gitRemoteIdentity: {
          canonicalKey: 'github.com/example/project-a',
          remoteName: 'origin',
          remoteUrl: 'https://github.com/example/project-a.git'
        }
      },
      {
        id: 'other',
        kind: 'git' as const,
        gitRemoteIdentity: {
          canonicalKey: 'github.com/example/project-b',
          remoteName: 'origin',
          remoteUrl: 'https://github.com/example/project-b.git'
        }
      }
    ]

    const initial = getInitialTaskRepoSelection(repos, 'hidden', ['other'])
    expect([...initial]).toEqual(['hidden'])
    expect([...normalizeTaskRepoSelection(repos, initial)]).toEqual(['hidden'])
  })
})
