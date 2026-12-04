import { describe, expect, it } from 'vitest'
import type { TabCluster } from '../tab-groups/tab-cluster'
import type { LayoutTab, WorkspaceLayoutModel } from '../workspace-layout-model'
import type { LayoutContext } from '../workspace-layout-command-types'
import {
  moveTabCluster,
  setTabCluster,
  updateTabCluster
} from './workspace-layout-cluster-commands'

const WORKSPACE = 'repo::/project'

const CLUSTER: TabCluster = { id: 'cluster-1', name: 'Alpha', color: '#3b82f6' }
const OTHER_CLUSTER: TabCluster = { id: 'cluster-2', name: 'Beta', color: '#22c55e' }

function tab(id: string, cluster?: TabCluster, isPinned?: boolean): LayoutTab {
  return {
    kind: 'terminal',
    id,
    entityId: id,
    createdAt: 1,
    customTitle: null,
    color: null,
    terminal: {},
    panes: { root: null },
    ...(cluster ? { cluster } : {}),
    ...(isPinned ? { isPinned } : {})
  }
}

function model(tabOrder: string[], tabs: LayoutTab[]): WorkspaceLayoutModel {
  return {
    hostId: 'local',
    workspaces: {
      [WORKSPACE]: {
        worktreeId: WORKSPACE,
        tabs,
        groups: [{ id: 'group-1', tabOrder }]
      }
    },
    records: {},
    legacy: { terminalRowOwners: {} }
  }
}

const CONTEXT: LayoutContext = {
  mintId: () => 'minted',
  mintLeafId: () => 'leaf',
  now: () => 0
}

function workspaceOf(result: ReturnType<typeof setTabCluster>) {
  if (!result.ok) {
    throw new Error(`command refused: ${result.code}`)
  }
  return result.model.workspaces[WORKSPACE]!
}

describe('setTabCluster', () => {
  it('moves a joining tab into the existing run and reuses its metadata', () => {
    const result = setTabCluster(
      model(['a', 'b', 'x', 'c'], [tab('a', CLUSTER), tab('b', CLUSTER), tab('x'), tab('c')]),
      {
        type: 'setTabCluster',
        workspace: WORKSPACE,
        tabId: 'c',
        cluster: { id: CLUSTER.id, name: 'Ignored', color: '#ef4444' }
      }
    )
    const workspace = workspaceOf(result)
    expect(workspace.groups[0]!.tabOrder).toEqual(['a', 'b', 'c', 'x'])
    expect(workspace.tabs.find((entry) => entry.id === 'c')?.cluster).toEqual(CLUSTER)
  })

  it('creates a group in place and refuses pinned tabs', () => {
    const result = setTabCluster(model(['a', 'b'], [tab('a'), tab('b')]), {
      type: 'setTabCluster',
      workspace: WORKSPACE,
      tabId: 'b',
      cluster: CLUSTER
    })
    const workspace = workspaceOf(result)
    expect(workspace.groups[0]!.tabOrder).toEqual(['a', 'b'])
    expect(workspace.tabs.find((entry) => entry.id === 'b')?.cluster).toEqual(CLUSTER)

    const refused = setTabCluster(model(['p'], [tab('p', undefined, true)]), {
      type: 'setTabCluster',
      workspace: WORKSPACE,
      tabId: 'p',
      cluster: CLUSTER
    })
    expect(refused.ok).toBe(false)
    if (!refused.ok) {
      expect(refused.code).toBe('invalid_params')
    }
  })
})

describe('updateTabCluster', () => {
  it('patches every member of the run', () => {
    const result = updateTabCluster(
      model(['a', 'b', 'x'], [tab('a', CLUSTER), tab('b', CLUSTER), tab('x')]),
      {
        type: 'updateTabCluster',
        workspace: WORKSPACE,
        tabId: 'a',
        groupId: 'group-1',
        clusterId: CLUSTER.id,
        name: 'Renamed',
        color: OTHER_CLUSTER.color,
        collapsed: true
      }
    )
    const workspace = workspaceOf(result)
    for (const id of ['a', 'b']) {
      expect(workspace.tabs.find((entry) => entry.id === id)?.cluster).toEqual({
        id: CLUSTER.id,
        name: 'Renamed',
        color: OTHER_CLUSTER.color,
        collapsed: true
      })
    }
    expect(workspace.tabs.find((entry) => entry.id === 'x')?.cluster).toBeUndefined()
  })

  it('keeps a single-member group at the end of the strip', () => {
    const result = updateTabCluster(model(['x', 'a'], [tab('x'), tab('a', CLUSTER)]), {
      type: 'updateTabCluster',
      workspace: WORKSPACE,
      tabId: 'a',
      groupId: 'group-1',
      clusterId: CLUSTER.id,
      name: 'Renamed'
    })
    expect(workspaceOf(result).tabs.find((entry) => entry.id === 'a')?.cluster).toEqual({
      ...CLUSTER,
      name: 'Renamed'
    })
  })
})

describe('moveTabCluster', () => {
  it('moves the whole run as one block', () => {
    const result = moveTabCluster(
      model(['a', 'b', 'x', 'y'], [tab('a', CLUSTER), tab('b', CLUSTER), tab('x'), tab('y')]),
      {
        type: 'moveTabCluster',
        workspace: WORKSPACE,
        tabId: 'a',
        groupId: 'group-1',
        clusterId: CLUSTER.id,
        index: 2
      },
      CONTEXT
    )
    expect(workspaceOf(result).groups[0]!.tabOrder).toEqual(['x', 'y', 'a', 'b'])
  })
})
