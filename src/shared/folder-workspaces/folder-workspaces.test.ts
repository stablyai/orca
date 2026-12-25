import { describe, expect, it } from 'vitest'
import { normalizeFolderWorkspaces } from './folder-workspaces'

describe('normalizeFolderWorkspaces', () => {
  it('keeps valid Claude defaults and drops malformed ones', () => {
    const groups = [
      {
        id: 'group',
        name: 'Group',
        parentPath: 'C:/',
        parentGroupId: null,
        createdFrom: 'manual' as const,
        tabOrder: 0,
        isCollapsed: false,
        color: null,
        createdAt: 0,
        updatedAt: 0
      }
    ]
    const workspaces = normalizeFolderWorkspaces(
      [
        {
          id: 'bound',
          projectGroupId: 'group',
          name: 'Bound folder',
          folderPath: 'C:/repo',
          claudeAccount: { kind: 'managed', accountId: 'account-1' }
        },
        {
          id: 'bad',
          projectGroupId: 'group',
          name: 'Bad folder',
          folderPath: 'C:/repo',
          claudeAccount: { kind: 'managed', accountId: '../outside' }
        }
      ],
      groups
    )

    expect(workspaces.find((workspace) => workspace.id === 'bound')?.claudeAccount).toEqual({
      kind: 'managed',
      accountId: 'account-1'
    })
    expect(workspaces.find((workspace) => workspace.id === 'bad')).not.toHaveProperty(
      'claudeAccount'
    )
  })
})
