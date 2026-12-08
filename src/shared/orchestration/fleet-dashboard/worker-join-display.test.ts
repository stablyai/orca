import { describe, expect, it } from 'vitest'
import type { JoinablePoolDetails } from '../worker-join/worker-join-contract'
import { fleetPoolCount, joinablePoolRowValue } from './worker-join-display'

const t = (_key: string, fallback: string, vars?: Record<string, string | number>): string =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => String(vars?.[name] ?? ''))

const unjoinedOnDemand: JoinablePoolDetails = {
  pool: {
    name: 'burst',
    maxMembers: 4,
    memberMaxWorkers: null,
    accepts: [],
    labels: {},
    trust: 'restricted',
    size: { cpu: 2, memoryMib: 4096, ephemeralMib: 0 },
    image: 'registry.example/worker@sha256:0000',
    namespace: 'workers',
    storageClass: null,
    storageGib: 10,
    mode: 'on-demand',
    createdAt: '2026-01-01T00:00:00.000Z'
  },
  coordinator: { addresses: ['100.64.0.1'], port: 7000, publicKeyB64: 'AAAA' },
  members: 0,
  manager: null
}

describe('joinable pools on the phone Fleet', () => {
  it('counts an on-demand pool before its manager joins and says it waits for it', () => {
    expect(fleetPoolCount([], [unjoinedOnDemand])).toBe(1)
    expect(joinablePoolRowValue(t, unjoinedOnDemand)).toBe('Waiting for its manager to join')
  })
})
