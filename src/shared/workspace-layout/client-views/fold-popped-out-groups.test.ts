import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '../published-layout/workspace-layout-published'
import { foldPoppedOutGroups, rewriteFoldedRemoteMoveTab } from './fold-popped-out-groups'
import { withoutGitGraph } from './workspace-layout-client-visibility'

function makeTab(id: string, kind: PublishedTab['kind'] = 'terminal'): PublishedTab {
  return {
    id,
    kind,
    entityId: id,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    createdAt: 1,
    customTitle: null,
    color: null
  }
}

function makeLayout(
  groups: { id: string; tabIds: string[] }[],
  groupLayout: PublishedWorkspaceLayout['groupLayout'],
  tabs: PublishedTab[]
): PublishedWorkspaceLayout {
  return {
    worktreeId: 'repo-1::/ws',
    groups,
    ...(groupLayout ? { groupLayout } : {}),
    tabs,
    editorFiles: [],
    browserTabs: []
  }
}

describe('foldPoppedOutGroups', () => {
  it('folds popped-out groups back at beforeTabId, reorders tabs canonically, and collapses groupLayout', () => {
    const split = makeLayout(
      [
        { id: 'g1', tabIds: ['t1', 't3'] },
        { id: 'g2', tabIds: ['t2'] }
      ],
      {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'g1' },
        second: { type: 'leaf', groupId: 'g2' }
      },
      [makeTab('t1'), makeTab('t3'), makeTab('t2', 'browser')]
    )

    const middle = foldPoppedOutGroups(split, [
      { groupId: 'g2', returnTo: { groupId: 'g1', beforeTabId: 't3' } }
    ])
    expect(middle.groups).toEqual([{ id: 'g1', tabIds: ['t1', 't2', 't3'] }])
    expect(middle.tabs.map((tab) => tab.id)).toEqual(['t1', 't2', 't3'])
    expect(middle.groupLayout).toEqual({ type: 'leaf', groupId: 'g1' })

    const atEndNull = foldPoppedOutGroups(split, [
      { groupId: 'g2', returnTo: { groupId: 'g1', beforeTabId: null } }
    ])
    expect(atEndNull.groups).toEqual([{ id: 'g1', tabIds: ['t1', 't3', 't2'] }])
    expect(atEndNull.tabs.map((tab) => tab.id)).toEqual(['t1', 't3', 't2'])

    const atEndMissing = foldPoppedOutGroups(split, [
      { groupId: 'g2', returnTo: { groupId: 'g1', beforeTabId: 'closed-tab' } }
    ])
    expect(atEndMissing.groups).toEqual([{ id: 'g1', tabIds: ['t1', 't3', 't2'] }])
    expect(atEndMissing.tabs.map((tab) => tab.id)).toEqual(['t1', 't3', 't2'])
  })

  it('preserves whole-group splits with no folds and ignores self-referential or chained folds', () => {
    const split = makeLayout(
      [
        { id: 'g1', tabIds: ['t1'] },
        { id: 'g2', tabIds: ['t2'] },
        { id: 'g3', tabIds: ['t3'] }
      ],
      {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'g1' },
        second: {
          type: 'split',
          direction: 'horizontal',
          ratio: 0.5,
          first: { type: 'leaf', groupId: 'g2' },
          second: { type: 'leaf', groupId: 'g3' }
        }
      },
      [makeTab('t1'), makeTab('t2'), makeTab('t3')]
    )

    expect(foldPoppedOutGroups(split, [])).toBe(split)
    expect(
      foldPoppedOutGroups(split, [
        { groupId: 'g1', returnTo: { groupId: 'g1', beforeTabId: null } },
        { groupId: 'g2', returnTo: { groupId: 'g3', beforeTabId: null } },
        { groupId: 'g3', returnTo: { groupId: 'g2', beforeTabId: null } }
      ])
    ).toBe(split)
  })

  it('resolves anchors supplied by pending folds before appending tabs', () => {
    const split = makeLayout(
      [
        { id: 'g0', tabIds: ['A', 'D'] },
        { id: 'gB', tabIds: ['B'] },
        { id: 'gC', tabIds: ['C'] }
      ],
      {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'g0' },
        second: {
          type: 'split',
          direction: 'horizontal',
          ratio: 0.5,
          first: { type: 'leaf', groupId: 'gB' },
          second: { type: 'leaf', groupId: 'gC' }
        }
      },
      [makeTab('A'), makeTab('D'), makeTab('B'), makeTab('C')]
    )
    const folded = foldPoppedOutGroups(split, [
      { groupId: 'gB', returnTo: { groupId: 'g0', beforeTabId: 'C' } },
      { groupId: 'gC', returnTo: { groupId: 'g0', beforeTabId: 'D' } }
    ])
    expect(folded.groups).toEqual([{ id: 'g0', tabIds: ['A', 'B', 'C', 'D'] }])
    expect(folded.tabs.map((tab) => tab.id)).toEqual(['A', 'B', 'C', 'D'])
  })

  it('rewrites remote moveTab reorders against the folded strip and updates returnTo anchors', () => {
    const layout = {
      groups: [
        { id: 'g0', worktreeId: 'ws', activeTabId: 'A', tabOrder: ['A', 'C'] },
        { id: 'gB', worktreeId: 'ws', activeTabId: 'B', tabOrder: ['B'] }
      ],
      tabs: [makeTab('A'), makeTab('C'), makeTab('B', 'browser')]
    }
    const folds = [{ groupId: 'gB', returnTo: { groupId: 'g0', beforeTabId: 'C' } }]

    const moveC = rewriteFoldedRemoteMoveTab(layout, folds, {
      type: 'moveTab',
      workspace: 'ws',
      tabId: 'C',
      toGroupId: 'g0',
      index: 1,
      afterTabId: 'A'
    })
    expect(moveC?.command).toEqual({
      type: 'moveTab',
      workspace: 'ws',
      tabId: 'C',
      toGroupId: 'g0',
      index: 1,
      afterTabId: 'A'
    })
    expect(moveC?.returnToUpdates).toEqual(new Map([['gB', null]]))

    const moveA = rewriteFoldedRemoteMoveTab(layout, folds, {
      type: 'moveTab',
      workspace: 'ws',
      tabId: 'A',
      toGroupId: 'g0',
      index: 1,
      afterTabId: 'B'
    })
    expect(moveA?.command).toEqual({
      type: 'moveTab',
      workspace: 'ws',
      tabId: 'A',
      toGroupId: 'g0',
      index: 0,
      afterTabId: null
    })
    expect(moveA?.returnToUpdates).toEqual(new Map([['gB', 'A']]))
  })

  it('resolves folded moveTab against tab visibility once and returns canonical coordinates', () => {
    const layout = {
      groups: [
        { id: 'g0', worktreeId: 'ws', activeTabId: 'A', tabOrder: ['A', 'H', 'C', 'D'] },
        { id: 'gB', worktreeId: 'ws', activeTabId: 'B', tabOrder: ['B'] }
      ],
      tabs: [
        makeTab('A'),
        makeTab('H', 'git-graph'),
        makeTab('C'),
        makeTab('D'),
        makeTab('B', 'browser')
      ]
    }
    const folds = [{ groupId: 'gB', returnTo: { groupId: 'g0', beforeTabId: 'C' } }]
    const moved = rewriteFoldedRemoteMoveTab(
      layout,
      folds,
      {
        type: 'moveTab',
        workspace: 'ws',
        tabId: 'D',
        toGroupId: 'g0',
        index: 2,
        afterTabId: 'B'
      },
      withoutGitGraph
    )
    expect(moved?.command).toEqual({
      type: 'moveTab',
      workspace: 'ws',
      tabId: 'D',
      toGroupId: 'g0',
      index: 2,
      afterTabId: 'H'
    })
    expect(moved?.returnToUpdates).toEqual(new Map([['gB', 'D']]))
  })
})
