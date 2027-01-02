import { describe, expect, it } from 'vitest'
import type { JoinedWorker } from '../worker-join/worker-join-contract'
import type { FleetHost } from './fleet-dashboard-contract'
import { groupFleetWorkers } from './fleet-worker-groups'

function host(environmentId: string, labels: Record<string, string>): FleetHost {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: grouping reads only id, name, labels, facts and fleetRole; the rest is unread.
  return { environmentId, name: environmentId, labels } as unknown as FleetHost
}

function joined(environmentId: string, pool: string | null): JoinedWorker {
  return {
    environmentId,
    name: environmentId,
    installationId: `install-${environmentId}`,
    machineKey: `machine-${environmentId}`,
    pool,
    linkId: 'link-1',
    state: 'joined',
    connected: true,
    joinedAt: '2026-01-01T00:00:00.000Z',
    retiredAt: null
  }
}

describe('groupFleetWorkers', () => {
  const hosts = [
    host('vm-1', {}),
    host('pod-1', { pool: 'burst' }),
    host('pod-2', { pool: 'burst' }),
    host('mgr-1', { 'orca.dev/pool-manager': 'burst' })
  ]

  it('puts a pool manager on its pool, never as a member or a machine, with or without the join list', () => {
    for (const join of [[], [joined('mgr-1', 'burst'), joined('pod-1', 'burst')]]) {
      const tree = groupFleetWorkers(hosts, [], join)
      expect(tree.machines.flatMap((g) => g.entries.map((e) => e.host.environmentId))).toEqual([
        'vm-1'
      ])
      expect(tree.pooled).toHaveLength(1)
      expect(tree.pooled[0].entries.map((e) => e.host.environmentId)).toEqual(['pod-1', 'pod-2'])
      expect(tree.pooled[0].manager?.host.environmentId).toBe('mgr-1')
    }
  })

  it('shows a pool whose only host so far is its manager', () => {
    const tree = groupFleetWorkers([host('mgr-1', { 'orca.dev/pool-manager': 'burst' })], [], [])
    expect(tree.machines).toEqual([])
    expect(
      tree.pooled.map((g) => [g.label, g.entries.length, g.manager?.host.environmentId])
    ).toEqual([['burst', 0, 'mgr-1']])
  })
})
