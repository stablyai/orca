import { expect, it } from 'vitest'
import { parseWorkspaceSessionSalvaging } from './workspace-session-salvage'

function restoredTab(tab: Record<string, unknown>) {
  const parsed = parseWorkspaceSessionSalvaging(sessionWithTab(tab))
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  return parsed.value.tabsByWorktree[WT]?.[0]
}

const WT = 'repo-1::C:\\repo'

function sessionWithTab(tab: Record<string, unknown>) {
  return {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: {
      [WT]: [
        {
          id: 'tab-1',
          ptyId: null,
          worktreeId: WT,
          title: 'Terminal 1',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1,
          ...tab
        }
      ]
    },
    terminalLayoutsByTabId: {}
  }
}

it("keeps a tab's chosen shell and host pin across a restart", () => {
  expect(restoredTab({ shellOverride: 'git-bash', forceHostRuntime: true })).toMatchObject({
    shellOverride: 'git-bash',
    forceHostRuntime: true
  })
})

it('drops only a malformed shell choice, not the tab', () => {
  const tab = restoredTab({ shellOverride: 42, forceHostRuntime: 'yes' })
  expect(tab?.id).toBe('tab-1')
  expect(tab).not.toHaveProperty('shellOverride', 42)
  expect(tab).not.toHaveProperty('forceHostRuntime', 'yes')
})
