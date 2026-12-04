import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'
import { loadWorkspaceLayout } from './workspace-layout-load'
import { nameBasedLoadContext } from './workspace-layout-minted-ids'
import { saveWorkspaceLayout } from './workspace-layout-save'
import { checkLayoutRoundTrip } from './workspace-layout-round-trip-check'

const WORKSPACE = 'repo-1::/project'
const HOST: ExecutionHostId = 'local'
const CLUSTER = { id: 'cluster-1', name: 'Group 1', color: '#3b82f6', collapsed: true }

function session(): WorkspaceSessionState {
  return {
    activeRepoId: null,
    activeWorktreeId: WORKSPACE,
    activeTabId: 'terminal-1',
    tabsByWorktree: {
      [WORKSPACE]: [
        {
          id: 'terminal-1',
          ptyId: null,
          worktreeId: WORKSPACE,
          title: 'Terminal',
          defaultTitle: 'Terminal',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    terminalLayoutsByTabId: {},
    unifiedTabs: {
      [WORKSPACE]: [
        {
          id: 'terminal-1',
          entityId: 'terminal-1',
          groupId: 'group-1',
          worktreeId: WORKSPACE,
          contentType: 'terminal',
          label: 'Terminal',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1,
          cluster: CLUSTER
        },
        {
          id: 'chat-1',
          entityId: 'session-1',
          groupId: 'group-1',
          worktreeId: WORKSPACE,
          contentType: 'agent-session',
          agentSessionAgent: 'claude',
          label: 'Chat',
          customLabel: null,
          color: null,
          sortOrder: 1,
          createdAt: 2,
          cluster: CLUSTER
        }
      ]
    },
    tabGroups: {
      [WORKSPACE]: [
        {
          id: 'group-1',
          worktreeId: WORKSPACE,
          activeTabId: 'terminal-1',
          tabOrder: ['terminal-1', 'chat-1']
        }
      ]
    },
    tabGroupLayouts: { [WORKSPACE]: { type: 'leaf', groupId: 'group-1' } }
  }
}

describe('cluster persistence', () => {
  it('loads, saves and reloads one collapsed group unchanged', () => {
    const initial = session()
    const first = loadWorkspaceLayout(HOST, initial, nameBasedLoadContext())
    expect(first.layout.workspaces[WORKSPACE]!.tabs.map((tab) => tab.cluster)).toEqual([
      CLUSTER,
      CLUSTER
    ])

    const saved = saveWorkspaceLayout(first)
    expect(saved.unifiedTabs?.[WORKSPACE]?.map((tab) => tab.cluster ?? undefined)).toEqual([
      CLUSTER,
      CLUSTER
    ])
    const second = loadWorkspaceLayout(HOST, saved, nameBasedLoadContext())
    expect(second.layout.workspaces[WORKSPACE]!.tabs.map((tab) => tab.cluster)).toEqual([
      CLUSTER,
      CLUSTER
    ])
    expect(checkLayoutRoundTrip(HOST, initial).findings).toEqual([])
  })

  it('drops groups that no longer satisfy the layout rules', () => {
    const split = session()
    split.unifiedTabs![WORKSPACE]!.push({
      id: 'terminal-2',
      entityId: 'terminal-2',
      groupId: 'group-1',
      worktreeId: WORKSPACE,
      contentType: 'terminal',
      label: 'Other',
      customLabel: null,
      color: null,
      sortOrder: 2,
      createdAt: 3,
      cluster: CLUSTER
    })
    split.tabsByWorktree![WORKSPACE]!.push({
      id: 'terminal-2',
      ptyId: null,
      worktreeId: WORKSPACE,
      title: 'Other',
      defaultTitle: 'Other',
      customTitle: null,
      color: null,
      sortOrder: 1,
      createdAt: 3
    })
    split.tabGroups![WORKSPACE]![0]!.tabOrder = ['terminal-2', 'terminal-1', 'chat-1']
    split.unifiedTabs![WORKSPACE]![0] = { ...split.unifiedTabs![WORKSPACE]![0]!, isPinned: true }

    const loaded = loadWorkspaceLayout(HOST, split, nameBasedLoadContext())
    const tabs = loaded.layout.workspaces[WORKSPACE]!.tabs
    expect(tabs.find((tab) => tab.id === 'terminal-1')?.cluster).toBeUndefined()
    expect(tabs.find((tab) => tab.id === 'terminal-2')?.cluster).toEqual(CLUSTER)
    expect(tabs.find((tab) => tab.id === 'chat-1')?.cluster).toBeUndefined()
  })
})
