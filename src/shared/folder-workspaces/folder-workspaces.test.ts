import { describe, expect, it } from 'vitest'
import { normalizeFolderWorkspaces } from './folder-workspaces'

describe('normalizeFolderWorkspaces', () => {
  it('keeps valid saved account pins across a reload and drops malformed ones', () => {
    const stored = [
      {
        id: 'pinned',
        projectGroupId: 'group',
        projectId: 'project',
        folderPath: '/work/a',
        claudeAccountId: 'work-account',
        codexAccountId: 'system-default'
      },
      {
        id: 'malformed',
        projectGroupId: 'group',
        projectId: 'project',
        folderPath: '/work/b',
        claudeAccountId: '../outside',
        codexAccountId: ''
      }
    ]

    const loaded = normalizeFolderWorkspaces(stored, [])
    const pinned = loaded.find((workspace) => workspace.id === 'pinned')!
    const malformed = loaded.find((workspace) => workspace.id === 'malformed')!

    expect(pinned.claudeAccountId).toBe('work-account')
    expect(pinned.codexAccountId).toBe('system-default')
    expect('claudeAccountId' in malformed).toBe(false)
    expect('codexAccountId' in malformed).toBe(false)
  })
})
