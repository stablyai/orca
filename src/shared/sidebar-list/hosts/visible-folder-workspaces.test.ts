import { describe, expect, it } from 'vitest'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import { DEFAULT_WORKSPACE_STATUSES } from '../../workspace/status/workspace-status-defaults'
import { selectVisibleSidebarFolderWorkspaces } from './visible-folder-workspaces'

const folder = (id: string, fields: Partial<FolderWorkspace>): FolderWorkspace => ({
  id,
  projectGroupId: 'group',
  name: id,
  folderPath: `/folders/${id}`,
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0,
  ...fields
})

const visibleIds = (hiddenWorkspaceStatusIds: string[]): string[] =>
  selectVisibleSidebarFolderWorkspaces({
    folderWorkspaces: [
      folder('done', { workspaceStatus: 'completed' }),
      folder('local-unknown', { workspaceStatus: 'blocked' }),
      folder('paired-blocked', { workspaceStatus: 'blocked', executionHostId: 'runtime:paired' }),
      folder('todo', { workspaceStatus: 'todo' })
    ],
    projectGroups: [],
    visibleHostIdSet: null,
    defaultHostId: 'local',
    filters: {
      hideWorkspacesFromOtherDevices: false,
      hideWorkspacesByStatus: true,
      hiddenWorkspaceStatusIds
    },
    pairedDeviceIdsByEnvironment: new Map(),
    workspaceStatuses: DEFAULT_WORKSPACE_STATUSES
  }).map((workspace) => workspace.id)

describe('selectVisibleSidebarFolderWorkspaces', () => {
  it('hides a folder workspace whose status is hidden', () => {
    expect(visibleIds(['completed'])).toEqual(['local-unknown', 'paired-blocked', 'todo'])
  })

  it("keeps a paired runtime's own column instead of reading it as the local default", () => {
    expect(visibleIds(['in-progress'])).toEqual(['done', 'paired-blocked', 'todo'])
  })
})
