import { expect, it } from 'vitest'
import { getFolderWorkspaceWorktree } from '../../folder-workspaces/folder-workspace-worktree'
import { multiRepoFolder } from '../../folder-workspaces/multi-repo-folder.test-fixture'
import { parseWindowChromeUIState } from '../../ui-chrome/window-chrome-ui-state'
import {
  sidebarArchiveIndex,
  updateSidebarArchive,
  withoutArchivedSidebarRows
} from './sidebar-archive'

it('restores a sidebar archive only for the original host and folder instance', () => {
  const local = { ...multiRepoFolder, createdAt: 1 }
  const ssh = { ...local, connectionId: 'box' }
  const replacement = { ...local, createdAt: 2 }
  const saved = updateSidebarArchive([], [getFolderWorkspaceWorktree(local)], true)
  const restored = parseWindowChromeUIState(
    JSON.parse(JSON.stringify({ sidebarArchivedWorkspaceKeys: saved }))
  )
  const hidden = sidebarArchiveIndex(restored?.sidebarArchivedWorkspaceKeys ?? [])

  expect(withoutArchivedSidebarRows([local, ssh, replacement], hidden)).toEqual([ssh, replacement])
})
