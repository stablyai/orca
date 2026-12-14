import { describe, expect, it } from 'vitest'
import type { JoinablePool } from '../worker-join/worker-join-contract'
import { joinablePoolFormOf, readJoinablePoolForm } from './joinable-pool-form'

const pool: JoinablePool = {
  name: 'k8s',
  maxMembers: 6,
  memberMaxWorkers: null,
  accepts: ['light', 'heavy'],
  labels: { team: 'build' },
  trust: 'restricted',
  size: { cpu: 2, memoryMib: 4096, ephemeralMib: 10240 },
  image: `registry.example.com/orca/worker@sha256:${'c'.repeat(64)}`,
  namespace: 'workers',
  persistentStorage: true,
  storageClass: null,
  storageGib: 40,
  volumeOnRetire: 'delete',
  mode: 'on-demand',
  onDemand: {
    minIdle: 1,
    maxPods: 6,
    maxSize: { cpu: 4, memoryMib: 8192, ephemeralMib: 0 },
    heavySize: { cpu: 8, memoryMib: 16384, ephemeralMib: 51200 },
    totalCpu: 32,
    totalMemoryMib: 65536,
    idleTimeoutMinutes: 30
  },
  createdAt: '2026-12-01T00:00:00.000Z'
}

describe('joinable pool form', () => {
  it('round-trips a pool with a heavy pod size and volume on retire', () => {
    const { createdAt: _createdAt, ...input } = pool
    expect(readJoinablePoolForm(joinablePoolFormOf(pool))).toEqual({ ok: true, pool: input })
  })

  it('refuses a heavy pod size above the totals', () => {
    const form = { ...joinablePoolFormOf(pool), heavyCpu: '40' }
    expect(readJoinablePoolForm(form)).toEqual({ ok: false, field: 'heavySize' })
  })
})
