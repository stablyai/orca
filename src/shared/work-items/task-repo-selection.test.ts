import { describe, expect, it } from 'vitest'
import { getInitialTaskRepoSelection, getTaskProjectPickerGroups } from './task-repo-selection'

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
})
