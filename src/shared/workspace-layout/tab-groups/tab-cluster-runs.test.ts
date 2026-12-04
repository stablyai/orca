import { describe, expect, it } from 'vitest'
import type { TabCluster } from './tab-cluster'
import {
  normalizeTabClusterRuns,
  orderTabIntoClusterRun,
  tabClusterMemberIds,
  tabClusterRuns
} from './tab-cluster-runs'
import { insertTabIdIntoOrder } from './tab-order'

const CLUSTER: TabCluster = { id: 'cluster-1', name: 'Group 1', color: '#3b82f6' }
const OTHER_CLUSTER: TabCluster = { id: 'cluster-2', name: 'Group 2', color: '#22c55e' }

type Row = {
  id: string
  isPinned?: boolean
  cluster?: TabCluster
}

function row(id: string, cluster?: TabCluster, isPinned?: boolean): Row {
  return { id, ...(cluster ? { cluster } : {}), ...(isPinned ? { isPinned } : {}) }
}

function orderOf(rows: readonly Row[]): string[] {
  return rows.map((entry) => entry.id)
}

function clusterIdOf(rows: readonly Row[], id: string): string | undefined {
  return rows.find((entry) => entry.id === id)?.cluster?.id
}

describe('tabClusterRuns', () => {
  it('reports only contiguous runs and ignores pinned membership', () => {
    const rows = [row('a', CLUSTER), row('b', CLUSTER), row('c'), row('d', CLUSTER)]
    expect(tabClusterRuns(['a', 'b', 'c', 'd'], rows).map((run) => run.tabIds)).toEqual([
      ['a', 'b'],
      ['d']
    ])
    expect(tabClusterMemberIds(['a', 'b', 'c', 'd'], rows, CLUSTER.id)).toEqual(['a', 'b', 'd'])
    expect(
      tabClusterRuns(['p', 'b'], [row('p', CLUSTER, true), row('b', CLUSTER)]).map(
        (run) => run.tabIds
      )
    ).toEqual([['b']])
  })
})

describe('normalizeTabClusterRuns', () => {
  it('adopts the run a dragged tab lands between', () => {
    const rows = [row('a', CLUSTER), row('b'), row('c', CLUSTER)]
    const normalized = normalizeTabClusterRuns(['a', 'b', 'c'], rows, 'b')
    expect(normalized.changed).toBe(true)
    expect(clusterIdOf(normalized.tabs, 'b')).toBe(CLUSTER.id)
    expect(orderOf(normalized.tabs)).toEqual(['a', 'b', 'c'])
  })

  it('leaves the group when a dragged tab lands outside every run', () => {
    const rows = [row('a', CLUSTER), row('b', CLUSTER), row('x')]
    const normalized = normalizeTabClusterRuns(['b', 'x', 'a'], rows, 'b')
    expect(normalized.changed).toBe(true)
    expect(clusterIdOf(normalized.tabs, 'b')).toBeUndefined()
    expect(clusterIdOf(normalized.tabs, 'a')).toBe(CLUSTER.id)
  })

  it('keeps the first run and clears a separated one', () => {
    const rows = [
      row('a', CLUSTER),
      row('b', CLUSTER),
      row('x'),
      row('c', CLUSTER),
      row('d', OTHER_CLUSTER)
    ]
    const normalized = normalizeTabClusterRuns(['a', 'b', 'x', 'c', 'd'], rows)
    expect(clusterIdOf(normalized.tabs, 'c')).toBeUndefined()
    expect(clusterIdOf(normalized.tabs, 'd')).toBe(OTHER_CLUSTER.id)
  })

  it('clears membership from pinned tabs', () => {
    const rows = [row('a', CLUSTER, true), row('b', CLUSTER)]
    const normalized = normalizeTabClusterRuns(['a', 'b'], rows, 'a')
    expect(clusterIdOf(normalized.tabs, 'a')).toBeUndefined()
    expect(clusterIdOf(normalized.tabs, 'b')).toBe(CLUSTER.id)
  })

  it('shares one metadata copy across a run', () => {
    const drifted = { ...CLUSTER, name: 'Drifted' }
    const rows = [row('a', CLUSTER), row('b', drifted)]
    const normalized = normalizeTabClusterRuns(['a', 'b'], rows, 'b')
    expect(normalized.tabs[0]!.cluster).toBe(normalized.tabs[1]!.cluster)
    expect(normalized.tabs[1]!.cluster?.name).toBe('Drifted')
  })
})

describe('cluster order helpers', () => {
  it('moves a joining tab after the run it joins', () => {
    const rows = [row('a', CLUSTER), row('b', CLUSTER), row('x'), row('c')]
    expect(orderTabIntoClusterRun(['a', 'b', 'x', 'c'], rows, 'c', CLUSTER.id)).toEqual([
      'a',
      'b',
      'c',
      'x'
    ])
  })

  it('places a new tab after an anchor inside a run', () => {
    const rows = [row('a', CLUSTER), row('b', CLUSTER), row('c')]
    expect(insertTabIdIntoOrder(['a', 'b', 'c'], rows, 'new', false, 'a')).toEqual([
      'a',
      'b',
      'new',
      'c'
    ])
  })
})
