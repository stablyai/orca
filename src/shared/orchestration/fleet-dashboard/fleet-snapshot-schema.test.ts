import { describe, expect, it } from 'vitest'
import { parseFleetSnapshot } from './fleet-snapshot-schema'

describe('parseFleetSnapshot', () => {
  it('fills sparse host and pool rows from another build and drops rows without an id', () => {
    const snapshot = parseFleetSnapshot({
      at: '2026-12-10T09:00:00.000Z',
      coordinator: { mode: 'basic' },
      hosts: { items: [{ environmentId: 'env-no-name', leaseState: 'away' }, { name: 'x' }] },
      pools: { items: [{ pool: { name: 'ci-pool' } }, {}] },
      projects: { items: [] },
      events: { items: [] }
    })
    expect(snapshot?.hosts.items).toEqual([
      {
        environmentId: 'env-no-name',
        name: 'env-no-name',
        hostClass: 'server',
        accepts: [],
        trust: 'none',
        labels: {},
        maxWorkers: null,
        facts: null,
        leaseState: 'away',
        load: 0,
        identityChangedAt: null,
        lease: null,
        workers: [],
        jobs: [],
        drain: null
      }
    ])
    expect(snapshot?.pools.items).toEqual([
      {
        pool: { name: 'ci-pool', maxMembers: 0, memberMaxWorkers: null, accepts: [], labels: {} },
        members: [],
        waiting: [],
        headroomAt: null
      }
    ])
    expect(parseFleetSnapshot({ at: 'x', hosts: { items: [] } })).toBeNull()
  })
})
