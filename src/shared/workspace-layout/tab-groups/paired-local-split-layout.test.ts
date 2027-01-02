import { describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { TabGroup, TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import {
  isSeparatePairedSplitLayoutWorkspace,
  reconcilePublishedLayoutWithLocalSplitLayout,
  reconcileRemoteTabsIntoLocalSplitLayout
} from './paired-local-split-layout'
import { relocateTabInLocalSplitLayout } from './paired-local-split-layout-placement'
import {
  parsePairedLocalSplitLayout,
  snapshotLocalSplitLayoutFromGroups,
  type PairedLocalSplitLayout
} from './paired-local-split-layout-codec'
import {
  createPairedLocalSplitLayoutStore,
  PAIRED_LOCAL_SPLIT_LAYOUT_STORAGE_KEY,
  type PairedLocalSplitLayoutStorage
} from './paired-local-split-layout-storage'

const WS = 'repo-1::/Users/dev/app'

function createMemoryStorage(): PairedLocalSplitLayoutStorage & { raw: Map<string, string> } {
  const raw = new Map<string, string>()
  return {
    raw,
    getItem: (key) => raw.get(key) ?? null,
    setItem: (key, value) => {
      raw.set(key, value)
    },
    removeItem: (key) => {
      raw.delete(key)
    }
  }
}

function makePublishedLayout(
  groups: { id: string; tabIds: string[] }[],
  groupLayout?: TabGroupLayoutNode
): PublishedWorkspaceLayout {
  const tabs = groups.flatMap((group) =>
    group.tabIds.map((id, index) => ({
      id,
      kind: 'terminal' as const,
      entityId: id,
      executionHostId: 'runtime:env-1' as const,
      createdAt: 100 + index,
      customTitle: null,
      color: null
    }))
  )
  return {
    worktreeId: WS,
    groups,
    ...(groupLayout ? { groupLayout } : {}),
    tabs,
    editorFiles: [],
    browserTabs: []
  }
}

describe('isSeparatePairedSplitLayoutWorkspace', () => {
  it('enables only for paired remote workspaces when keepPairedSplitLayoutSeparate is true', () => {
    expect(
      isSeparatePairedSplitLayoutWorkspace({ keepPairedSplitLayoutSeparate: false }, 'env-1')
    ).toBe(false)
    expect(isSeparatePairedSplitLayoutWorkspace({}, 'env-1')).toBe(false)
    expect(isSeparatePairedSplitLayoutWorkspace(null, 'env-1')).toBe(false)
    expect(
      isSeparatePairedSplitLayoutWorkspace({ keepPairedSplitLayoutSeparate: true }, null)
    ).toBe(false)
    expect(isSeparatePairedSplitLayoutWorkspace({ keepPairedSplitLayoutSeparate: true }, '')).toBe(
      false
    )
    expect(
      isSeparatePairedSplitLayoutWorkspace({ keepPairedSplitLayoutSeparate: true }, 'wsl:Ubuntu')
    ).toBe(false)
    expect(
      isSeparatePairedSplitLayoutWorkspace(
        { keepPairedSplitLayoutSeparate: true },
        'env-1',
        'person:folder-1:bot-1:acct-1'
      )
    ).toBe(false)
    expect(
      isSeparatePairedSplitLayoutWorkspace({ keepPairedSplitLayoutSeparate: true }, 'env-1')
    ).toBe(true)
    expect(
      isSeparatePairedSplitLayoutWorkspace(
        { keepPairedSplitLayoutSeparate: true },
        'relayed-wsl:desktop-b:wsl%3AUbuntu',
        WS
      )
    ).toBe(true)
  })
})

describe('reconcileRemoteTabsIntoLocalSplitLayout', () => {
  it('preserves local split structure, ratios, and group membership when remote rearranges splits', () => {
    const localLayout: PairedLocalSplitLayout = {
      groups: [
        { id: 'local-1', tabIds: ['t1', 't2'], activeTabId: 't2', recentTabIds: ['t1', 't2'] },
        { id: 'local-2', tabIds: ['t3'], activeTabId: 't3', recentTabIds: ['t3'] }
      ],
      groupLayout: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', groupId: 'local-1' },
        second: { type: 'leaf', groupId: 'local-2' },
        ratio: 0.35
      },
      activeGroupId: 'local-1',
      updatedAt: 1000
    }
    const remoteThreeWay: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      ratio: 0.33,
      first: { type: 'leaf', groupId: 'remote-1' },
      second: {
        type: 'split',
        direction: 'vertical',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'remote-2' },
        second: { type: 'leaf', groupId: 'remote-3' }
      }
    }

    const result = reconcileRemoteTabsIntoLocalSplitLayout(localLayout, {
      groups: [
        { id: 'remote-1', tabIds: ['t1'] },
        { id: 'remote-2', tabIds: ['t2'] },
        { id: 'remote-3', tabIds: ['t3'] }
      ],
      groupLayout: remoteThreeWay,
      activeGroupId: 'remote-3'
    })

    expect(result.groups).toEqual([
      { id: 'local-1', tabIds: ['t1', 't2'], activeTabId: 't2', recentTabIds: ['t1', 't2'] },
      { id: 'local-2', tabIds: ['t3'], activeTabId: 't3', recentTabIds: ['t3'] }
    ])
    expect(result.groupLayout).toEqual(localLayout.groupLayout)
    expect(result.activeGroupId).toBe('local-1')
  })

  it('adds newly opened remote tabs into the active local group in deterministic order', () => {
    const localLayout: PairedLocalSplitLayout = {
      groups: [
        { id: 'local-1', tabIds: ['t1'], activeTabId: 't1', recentTabIds: ['t1'] },
        { id: 'local-2', tabIds: ['t2'], activeTabId: 't2', recentTabIds: ['t2'] }
      ],
      groupLayout: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', groupId: 'local-1' },
        second: { type: 'leaf', groupId: 'local-2' },
        ratio: 0.62
      },
      activeGroupId: 'local-2',
      updatedAt: 1000
    }

    const result = reconcileRemoteTabsIntoLocalSplitLayout(localLayout, {
      groups: [
        { id: 'remote-1', tabIds: ['t1', 't3'] },
        { id: 'remote-2', tabIds: ['t2', 't4'] }
      ]
    })

    expect(result.groups).toEqual([
      { id: 'local-1', tabIds: ['t1'], activeTabId: 't1', recentTabIds: ['t1'] },
      { id: 'local-2', tabIds: ['t2', 't3', 't4'], activeTabId: 't2', recentTabIds: ['t2'] }
    ])
    expect(result.groupLayout).toEqual(localLayout.groupLayout)
    expect(result.activeGroupId).toBe('local-2')
  })

  it('honors preferredGroupIdByTabId for locally requested new tab placement', () => {
    const localLayout: PairedLocalSplitLayout = {
      groups: [
        { id: 'local-1', tabIds: ['t1'], activeTabId: 't1', recentTabIds: ['t1'] },
        { id: 'local-2', tabIds: ['t2'], activeTabId: 't2', recentTabIds: ['t2'] }
      ],
      groupLayout: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', groupId: 'local-1' },
        second: { type: 'leaf', groupId: 'local-2' },
        ratio: 0.4
      },
      activeGroupId: 'local-1',
      updatedAt: 1000
    }

    const result = reconcileRemoteTabsIntoLocalSplitLayout(
      localLayout,
      { groups: [{ id: 'remote-1', tabIds: ['t1', 't2', 't3'] }] },
      { preferredGroupIdByTabId: new Map([['t3', 'local-2']]) }
    )

    expect(result.groups[0]?.tabIds).toEqual(['t1'])
    expect(result.groups[1]?.tabIds).toEqual(['t2', 't3'])
    expect(result.groupLayout).toEqual(localLayout.groupLayout)
  })

  it('removes closed remote tabs, collapses emptied secondary splits, and preserves surviving ratios', () => {
    const localLayout: PairedLocalSplitLayout = {
      groups: [
        { id: 'g1', tabIds: ['t1', 't2'], activeTabId: 't2', recentTabIds: ['t1', 't2'] },
        { id: 'g2', tabIds: ['t3'], activeTabId: 't3', recentTabIds: ['t3'] },
        { id: 'g3', tabIds: ['t4'], activeTabId: 't4', recentTabIds: ['t4'] }
      ],
      groupLayout: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.3,
        first: { type: 'leaf', groupId: 'g1' },
        second: {
          type: 'split',
          direction: 'vertical',
          ratio: 0.7,
          first: { type: 'leaf', groupId: 'g2' },
          second: { type: 'leaf', groupId: 'g3' }
        }
      },
      activeGroupId: 'g2',
      updatedAt: 1000
    }

    const result = reconcileRemoteTabsIntoLocalSplitLayout(localLayout, {
      groups: [{ id: 'remote-root', tabIds: ['t1', 't4'] }]
    })

    expect(result.groups).toEqual([
      { id: 'g1', tabIds: ['t1'], activeTabId: 't1', recentTabIds: ['t1'] },
      { id: 'g3', tabIds: ['t4'], activeTabId: 't4', recentTabIds: ['t4'] }
    ])
    expect(result.groupLayout).toEqual({
      type: 'split',
      direction: 'horizontal',
      ratio: 0.3,
      first: { type: 'leaf', groupId: 'g1' },
      second: { type: 'leaf', groupId: 'g3' }
    })
    expect(result.activeGroupId).toBe('g3')
  })

  it('keeps explicitly reserved empty local split groups until filled or closed', () => {
    const localLayout: PairedLocalSplitLayout = {
      groups: [
        { id: 'g1', tabIds: ['t1'], activeTabId: 't1', recentTabIds: ['t1'] },
        { id: 'g-empty', tabIds: [], activeTabId: null, recentTabIds: [] }
      ],
      groupLayout: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'g1' },
        second: { type: 'leaf', groupId: 'g-empty' }
      },
      activeGroupId: 'g-empty',
      updatedAt: 1000
    }

    const result = reconcileRemoteTabsIntoLocalSplitLayout(
      localLayout,
      { groups: [{ id: 'remote-root', tabIds: ['t1'] }] },
      { reservedEmptyGroupIds: new Set(['g-empty']) }
    )

    expect(result.groups.map((group) => group.id)).toEqual(['g1', 'g-empty'])
    expect(result.groupLayout).toEqual(localLayout.groupLayout)
    expect(result.activeGroupId).toBe('g-empty')
  })

  it('falls back cleanly to remote layout when local layout is missing or empty', () => {
    const remoteLayout: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      ratio: 0.45,
      first: { type: 'leaf', groupId: 'remote-1' },
      second: { type: 'leaf', groupId: 'remote-2' }
    }
    const result = reconcileRemoteTabsIntoLocalSplitLayout(null, {
      groups: [
        { id: 'remote-1', tabIds: ['t1'] },
        { id: 'remote-2', tabIds: ['t2'] }
      ],
      groupLayout: remoteLayout,
      activeGroupId: 'remote-2'
    })

    expect(result.groups.map((g) => ({ id: g.id, tabIds: g.tabIds }))).toEqual([
      { id: 'remote-1', tabIds: ['t1'] },
      { id: 'remote-2', tabIds: ['t2'] }
    ])
    expect(result.groupLayout).toEqual(remoteLayout)
    expect(result.activeGroupId).toBe('remote-2')
  })

  it('deduplicates tabs across groups and projects PublishedWorkspaceLayout canonically', () => {
    const corruptLocal: PairedLocalSplitLayout = {
      groups: [
        { id: 'g1', tabIds: ['t1', 't2', 't1'], activeTabId: 't1', recentTabIds: ['t1'] },
        { id: 'g2', tabIds: ['t2', 't3'], activeTabId: 't3', recentTabIds: ['t3'] }
      ],
      groupLayout: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.4,
        first: { type: 'leaf', groupId: 'g1' },
        second: { type: 'leaf', groupId: 'g2' }
      },
      activeGroupId: 'g1',
      updatedAt: 1000
    }
    const remote = makePublishedLayout(
      [
        { id: 'r1', tabIds: ['t3', 't1'] },
        { id: 'r2', tabIds: ['t2', 't4'] }
      ],
      {
        type: 'split',
        direction: 'vertical',
        ratio: 0.8,
        first: { type: 'leaf', groupId: 'r1' },
        second: { type: 'leaf', groupId: 'r2' }
      }
    )

    const { layout, reconciled } = reconcilePublishedLayoutWithLocalSplitLayout(
      remote,
      corruptLocal
    )
    expect(reconciled.groups.map((g) => ({ id: g.id, tabIds: g.tabIds }))).toEqual([
      { id: 'g1', tabIds: ['t1', 't2', 't4'] },
      { id: 'g2', tabIds: ['t3'] }
    ])
    expect(layout.groups).toEqual([
      { id: 'g1', tabIds: ['t1', 't2', 't4'] },
      { id: 'g2', tabIds: ['t3'] }
    ])
    expect(layout.tabs.map((tab) => tab.id)).toEqual(['t1', 't2', 't4', 't3'])
    expect(layout.groupLayout).toEqual(corruptLocal.groupLayout)
  })
})

describe('createPairedLocalSplitLayoutStore', () => {
  it('isolates identical workspaceIds across different paired hosts and persists across reload', () => {
    const storage = createMemoryStorage()
    const hostA = toRuntimeExecutionHostId('env-desktop-a')
    const hostB = toRuntimeExecutionHostId('env-desktop-b')
    const groupsA: TabGroup[] = [
      { id: 'a1', worktreeId: WS, activeTabId: 't1', tabOrder: ['t1'] },
      { id: 'a2', worktreeId: WS, activeTabId: 't2', tabOrder: ['t2'] }
    ]
    const layoutA: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      ratio: 0.35,
      first: { type: 'leaf', groupId: 'a1' },
      second: { type: 'leaf', groupId: 'a2' }
    }
    const groupsB: TabGroup[] = [
      { id: 'b1', worktreeId: WS, activeTabId: 't1', tabOrder: ['t1', 't2'] }
    ]
    const layoutB: TabGroupLayoutNode = { type: 'leaf', groupId: 'b1' }

    const store1 = createPairedLocalSplitLayoutStore({ storage })
    store1.set(hostA, WS, snapshotLocalSplitLayoutFromGroups(groupsA, layoutA, 'a2', 1000))
    store1.set(hostB, WS, snapshotLocalSplitLayoutFromGroups(groupsB, layoutB, 'b1', 1001))

    // Fresh store instance simulates full app reload / restart.
    const store2 = createPairedLocalSplitLayoutStore({ storage })
    expect(store2.get(hostA, WS)?.groupLayout).toEqual(layoutA)
    expect(store2.get(hostA, WS)?.activeGroupId).toBe('a2')
    expect(store2.get(hostB, WS)?.groupLayout).toEqual(layoutB)
    expect(store2.get(hostB, WS)?.groups.map((g) => g.tabIds)).toEqual([['t1', 't2']])
  })

  it('tolerates corrupt JSON and invalid layout schemas without throwing', () => {
    const storage = createMemoryStorage()
    const host = toRuntimeExecutionHostId('env-1')
    storage.raw.set(PAIRED_LOCAL_SPLIT_LAYOUT_STORAGE_KEY, '{corrupt json')
    const store1 = createPairedLocalSplitLayoutStore({ storage })
    expect(store1.get(host, WS)).toBeNull()

    storage.raw.set(
      PAIRED_LOCAL_SPLIT_LAYOUT_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        hosts: {
          [host]: {
            [WS]: {
              groups: [{ id: 'g1', tabIds: ['t1'] }],
              groupLayout: {
                type: 'split',
                direction: 'horizontal',
                ratio: Number.NaN,
                first: { type: 'leaf', groupId: 'g1' },
                second: { type: 'leaf', groupId: 'g1' }
              },
              updatedAt: 5
            }
          }
        }
      })
    )
    const parsed = parsePairedLocalSplitLayout(
      JSON.parse(storage.raw.get(PAIRED_LOCAL_SPLIT_LAYOUT_STORAGE_KEY)!).hosts[host][WS]
    )
    expect(parsed?.groups).toEqual([
      { id: 'g1', tabIds: ['t1'], activeTabId: 't1', recentTabIds: [] }
    ])
    expect(parsed?.groupLayout).toEqual({ type: 'leaf', groupId: 'g1' })
  })

  it('enforces bounded entry retention and prunes removed workspaces and hosts', () => {
    const storage = createMemoryStorage()
    const host = toRuntimeExecutionHostId('env-1')
    const store = createPairedLocalSplitLayoutStore({ storage, maxEntries: 3 })
    for (let i = 1; i <= 4; i += 1) {
      store.set(host, `ws-${i}`, {
        groups: [{ id: `g-${i}`, tabIds: [`t-${i}`] }],
        groupLayout: { type: 'leaf', groupId: `g-${i}` },
        activeGroupId: `g-${i}`,
        updatedAt: i * 10
      })
    }
    expect(store.get(host, 'ws-1')).toBeNull()
    expect(store.get(host, 'ws-2')).not.toBeNull()
    expect(store.get(host, 'ws-4')).not.toBeNull()

    store.pruneHostWorkspaces(host, new Set(['ws-3', 'ws-4']))
    expect(store.get(host, 'ws-2')).toBeNull()
    expect(store.get(host, 'ws-3')).not.toBeNull()

    store.removeHost(host)
    expect(store.get(host, 'ws-3')).toBeNull()
    expect(store.get(host, 'ws-4')).toBeNull()
  })
})

describe('relocateTabInLocalSplitLayout', () => {
  it('supports activate: false without stealing workspace or target-group focus, and falls back on source collapse', () => {
    const splitTree: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'leaf', groupId: 'A' },
      second: { type: 'leaf', groupId: 'B' }
    }
    const base: PairedLocalSplitLayout = {
      groups: [
        { id: 'A', tabIds: ['t1', 'newTab'], activeTabId: 't1', recentTabIds: ['t1'] },
        { id: 'B', tabIds: ['t2'], activeTabId: 't2', recentTabIds: ['t2'] }
      ],
      groupLayout: splitTree,
      activeGroupId: 'A',
      updatedAt: 100
    }

    // activate: false preserves active group A and group B's activeTabId/recentTabIds.
    const quiet = relocateTabInLocalSplitLayout(base, 'newTab', 'B', undefined, 500, {
      activate: false
    })
    expect(quiet?.groups).toEqual([
      { id: 'A', tabIds: ['t1'], activeTabId: 't1', recentTabIds: ['t1'] },
      { id: 'B', tabIds: ['t2', 'newTab'], activeTabId: 't2', recentTabIds: ['t2'] }
    ])
    expect(quiet?.activeGroupId).toBe('A')

    // Default (activate omitted) still activates B and newTab (pane detach behavior).
    const focused = relocateTabInLocalSplitLayout(base, 'newTab', 'B', undefined, 500)
    expect(focused?.activeGroupId).toBe('B')
    expect(focused?.groups[1]?.activeTabId).toBe('newTab')

    // Empty target group still picks newTab as activeTabId while keeping A active.
    const emptyTarget: PairedLocalSplitLayout = {
      groups: [
        { id: 'A', tabIds: ['t1', 'newTab'], activeTabId: 't1', recentTabIds: ['t1'] },
        { id: 'B', tabIds: [], activeTabId: null, recentTabIds: [] }
      ],
      groupLayout: splitTree,
      activeGroupId: 'A',
      updatedAt: 100
    }
    const intoEmpty = relocateTabInLocalSplitLayout(emptyTarget, 'newTab', 'B', undefined, 500, {
      activate: false
    })
    expect(intoEmpty?.activeGroupId).toBe('A')
    expect(intoEmpty?.groups[1]).toEqual({
      id: 'B',
      tabIds: ['newTab'],
      activeTabId: 'newTab',
      recentTabIds: ['newTab']
    })

    // Collapsing active source group falls back cleanly to a surviving group (never dangling A).
    const soleSource: PairedLocalSplitLayout = {
      groups: [
        { id: 'A', tabIds: ['newTab'], activeTabId: 'newTab', recentTabIds: ['newTab'] },
        { id: 'B', tabIds: ['t2'], activeTabId: 't2', recentTabIds: ['t2'] }
      ],
      groupLayout: splitTree,
      activeGroupId: 'A',
      updatedAt: 100
    }
    const collapsed = relocateTabInLocalSplitLayout(soleSource, 'newTab', 'B', undefined, 500, {
      activate: false
    })
    expect(collapsed?.groups).toEqual([
      { id: 'B', tabIds: ['t2', 'newTab'], activeTabId: 't2', recentTabIds: ['t2'] }
    ])
    expect(collapsed?.activeGroupId).toBe('B')
  })

  it('preserves existing tab order when tab is already in target group and targetIndex is omitted', () => {
    const layout: PairedLocalSplitLayout = {
      groups: [
        { id: 'A', tabIds: ['t0'], activeTabId: 't0', recentTabIds: ['t0'] },
        {
          id: 'B',
          tabIds: ['old', 'first', 'second'],
          activeTabId: 'old',
          recentTabIds: ['old']
        }
      ],
      groupLayout: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'A' },
        second: { type: 'leaf', groupId: 'B' }
      },
      activeGroupId: 'A',
      updatedAt: 100
    }

    const sameQuiet = relocateTabInLocalSplitLayout(layout, 'first', 'B', undefined, 200, {
      activate: false
    })
    expect(sameQuiet?.groups[1]).toEqual({
      id: 'B',
      tabIds: ['old', 'first', 'second'],
      activeTabId: 'old',
      recentTabIds: ['old']
    })
    expect(sameQuiet?.activeGroupId).toBe('A')

    const sameActive = relocateTabInLocalSplitLayout(layout, 'first', 'B', undefined, 200)
    expect(sameActive?.groups[1]).toEqual({
      id: 'B',
      tabIds: ['old', 'first', 'second'],
      activeTabId: 'first',
      recentTabIds: ['old', 'first']
    })
    expect(sameActive?.activeGroupId).toBe('B')

    const explicitIndex = relocateTabInLocalSplitLayout(layout, 'first', 'B', 2, 200, {
      activate: false
    })
    expect(explicitIndex?.groups[1]?.tabIds).toEqual(['old', 'second', 'first'])

    const afterAnchor = relocateTabInLocalSplitLayout(layout, 'second', undefined, undefined, 200, {
      activate: false,
      afterTabId: 'old'
    })
    expect(afterAnchor?.groups[1]?.tabIds).toEqual(['old', 'second', 'first'])
  })

  it('places arriving remote tabs at pending afterTabId, afterTabId null, or index preserving multi-tab order', () => {
    const local: PairedLocalSplitLayout = {
      groups: [{ id: 'g1', tabIds: ['a', 'b'], activeTabId: 'a', recentTabIds: ['a'] }],
      groupLayout: { type: 'leaf', groupId: 'g1' },
      activeGroupId: 'g1',
      updatedAt: 100
    }
    const afterResult = reconcileRemoteTabsIntoLocalSplitLayout(
      local,
      { groups: [{ id: 'r1', tabIds: ['a', 'b', 't1', 't2'] }] },
      {
        preferredGroupIdByTabId: new Map([
          ['t1', { groupId: 'g1', afterTabId: 'a' }],
          ['t2', { groupId: 'g1', afterTabId: 'a' }]
        ])
      }
    )
    expect(afterResult.groups[0]?.tabIds).toEqual(['a', 't1', 't2', 'b'])

    const frontResult = reconcileRemoteTabsIntoLocalSplitLayout(
      local,
      { groups: [{ id: 'r1', tabIds: ['a', 'b', 't1', 't2'] }] },
      {
        preferredGroupIdByTabId: new Map([
          ['t1', { groupId: 'g1', afterTabId: null }],
          ['t2', { groupId: 'g1', afterTabId: null }]
        ])
      }
    )
    expect(frontResult.groups[0]?.tabIds).toEqual(['t1', 't2', 'a', 'b'])
  })
})
