import { describe, expect, it } from 'vitest'
import { workspaceSessionStateSchema } from './workspace-session-schema'

const WORKSPACE = 'repo::/project'

function sessionTab(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'tab-1',
    entityId: 'tab-1',
    groupId: 'group-1',
    worktreeId: WORKSPACE,
    contentType: 'agent-session',
    label: 'Chat',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    ...overrides
  }
}

function parseTab(tab: Record<string, unknown>) {
  const result = workspaceSessionStateSchema.parse({
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    unifiedTabs: { [WORKSPACE]: [tab] }
  })
  return result.unifiedTabs?.[WORKSPACE]?.[0]
}

describe('persisted tab clusters', () => {
  it('keeps a valid group through a parse', () => {
    const parsed = parseTab(
      sessionTab({
        cluster: { id: 'cluster-1', name: 'Group 1', color: '#3b82f6', collapsed: true }
      })
    )
    expect(parsed?.cluster).toEqual({
      id: 'cluster-1',
      name: 'Group 1',
      color: '#3b82f6',
      collapsed: true
    })
  })

  it('drops a corrupt group without dropping the tab', () => {
    for (const cluster of [
      { id: 'cluster-1', name: 'Group 1', color: 'blue' },
      { id: 'cluster-1', name: '   ', color: '#3b82f6' },
      { id: '', name: 'Group 1', color: '#3b82f6' }
    ]) {
      const parsed = parseTab(sessionTab({ cluster }))
      expect(parsed?.id).toBe('tab-1')
      expect(parsed?.cluster).toBeUndefined()
    }
  })
})
