import { expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../orca-profiles/constants'
import { workspaceSessionListsTerminalTab } from './workspace-session-terminal-tab-close'

it('matches persisted terminal owners across Windows path spelling without merging repositories or folder instances', () => {
  const session = getDefaultWorkspaceSession()
  const worktree = 'repo::C:\\Projects\\App::workspace:11111111-1111-4111-8111-111111111111'
  session.tabsByWorktree[worktree] = [
    {
      id: 'terminal',
      ptyId: null,
      worktreeId: worktree,
      title: '',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
  ]
  session.unifiedTabs = {
    [worktree]: [
      {
        id: 'unified',
        entityId: 'other-terminal',
        groupId: 'group',
        worktreeId: worktree,
        contentType: 'terminal',
        label: '',
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
  }
  const equivalent = 'repo::c:/projects/app::workspace:11111111-1111-4111-8111-111111111111'
  for (const tabId of ['terminal', 'other-terminal']) {
    expect(workspaceSessionListsTerminalTab(session, equivalent, tabId)).toBe(true)
    expect(
      workspaceSessionListsTerminalTab(session, equivalent.replace('repo::', 'other::'), tabId)
    ).toBe(false)
    expect(
      workspaceSessionListsTerminalTab(
        session,
        'repo::c:/projects/app::workspace:22222222-2222-4222-8222-222222222222',
        tabId
      )
    ).toBe(false)
  }
})
