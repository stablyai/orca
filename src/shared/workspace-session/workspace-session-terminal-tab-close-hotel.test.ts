import { describe, expect, it } from 'vitest'
import type { Tab } from '../workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from './workspace-session-state-types'
import { closeTerminalTabInWorkspaceSession } from './workspace-session-terminal-tab-close'

function tab(id: string, contentType: Tab['contentType']): Tab {
  return {
    id,
    entityId: id,
    groupId: 'g1',
    worktreeId: 'wt',
    contentType,
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

function session(order: string[], active: string, recent: string[]): WorkspaceSessionState {
  return {
    activeRepoId: 'repo',
    activeWorktreeId: 'wt',
    activeTabId: 'term-1',
    tabsByWorktree: {
      wt: [
        {
          id: 'term-1',
          ptyId: null,
          worktreeId: 'wt',
          title: 't1',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 0
        },
        {
          id: 'term-2',
          ptyId: null,
          worktreeId: 'wt',
          title: 't2',
          customTitle: null,
          color: null,
          sortOrder: 1,
          createdAt: 0
        }
      ]
    },
    terminalLayoutsByTabId: {},
    unifiedTabs: {
      wt: [tab('term-1', 'terminal'), tab('hotel-1', 'hotel'), tab('term-2', 'terminal')]
    },
    tabGroups: {
      wt: [
        { id: 'g1', worktreeId: 'wt', activeTabId: active, tabOrder: order, recentTabIds: recent }
      ]
    },
    activeGroupIdByWorktree: { wt: 'g1' }
  }
}

describe('closing a terminal beside a Hotel tab', () => {
  it('makes the Hotel the active surface when it was the previous tab', () => {
    const { session: next, closed } = closeTerminalTabInWorkspaceSession(
      session(['term-1', 'hotel-1', 'term-2'], 'term-1', ['term-2', 'hotel-1', 'term-1']),
      'wt',
      'term-1'
    )
    expect(closed).toBe(true)
    expect(next.tabGroups?.wt[0].activeTabId).toBe('hotel-1')
    expect(next.activeTabTypeByWorktree?.wt).toBe('hotel')
    expect(next.activeFileIdByWorktree?.wt).toBe('hotel-1')
    // The terminal fallback stays a terminal id: a strip must read the Hotel's activity from the
    // group's active tab (as TerminalTitlebarTabs and TabGroupHeaderStrip now both do).
    expect(next.activeTabIdByWorktree?.wt).toBe('term-2')
  })

  it('returns to a terminal and leaves the Hotel tab in place when the terminal was previous', () => {
    const { session: next } = closeTerminalTabInWorkspaceSession(
      session(['term-1', 'hotel-1', 'term-2'], 'term-1', ['hotel-1', 'term-2', 'term-1']),
      'wt',
      'term-1'
    )
    expect(next.tabGroups?.wt[0]).toMatchObject({
      activeTabId: 'term-2',
      tabOrder: ['hotel-1', 'term-2']
    })
    expect(next.activeTabTypeByWorktree?.wt).toBe('terminal')
  })
})
