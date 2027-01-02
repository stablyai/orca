import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { PairedServerListItem } from '../../rpc-contract/paired-server-asks-params'
import {
  outboundServersOfHost,
  resolvePairedServerClients,
  unresolvedOutboundProbeHosts,
  verifiedOneWayOutboundServers,
  type PairedServerHostRead
} from './paired-server-host-match'
import {
  createUnresolvedProbeRefresher,
  hostsNeedingPairingRefresh,
  UNRESOLVED_PROBE_RETRY_DELAYS_MS
} from './paired-server-probe-refresh'
import { createPairedServerHostStore } from './paired-server-host-store'

const server = (
  environmentId: string,
  serverKey: string | null,
  supported: boolean | null
): PairedServerListItem => ({
  environmentId,
  serverName: environmentId,
  serverKey,
  access: null,
  supported
})

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

function createManualClock() {
  let nextId = 1
  const pending = new Map<number, { delayMs: number; run: () => void }>()
  return {
    pending,
    schedule: (run: () => void, delayMs: number): (() => void) => {
      const id = nextId++
      pending.set(id, { delayMs, run })
      return () => {
        pending.delete(id)
      }
    },
    fireNext: (): number | null => {
      const first = pending.entries().next()
      if (first.done) {
        return null
      }
      const [id, task] = first.value
      pending.delete(id)
      task.run()
      return task.delayMs
    }
  }
}

describe('unresolvedOutboundProbeHosts and createUnresolvedProbeRefresher', () => {
  const HOST_A: ExecutionHostId = 'runtime:mac-a'
  const HOST_B: ExecutionHostId = 'runtime:mac-b'
  const serverARead: PairedServerHostRead = {
    installationId: 'inst-a',
    servers: [server('a-to-b', 'key-b', null)]
  }

  it('withholds outbound targets while Server A supported is null, refreshes without live changes, and exposes one-way target once settled', async () => {
    const clock = createManualClock()
    const refreshed: (readonly ExecutionHostId[])[] = []
    let reads = new Map<ExecutionHostId, PairedServerHostRead>([
      [
        'local',
        {
          installationId: 'inst-mac',
          servers: [server('mac-a', 'key-a', null), server('mac-b', 'key-b', null)]
        }
      ],
      [HOST_A, serverARead],
      [HOST_B, { installationId: 'inst-b', servers: [] }]
    ])

    const compute = () => {
      const fullOutbound = outboundServersOfHost(reads.get('local'), reads.get(HOST_A), HOST_A)
      return {
        verified: verifiedOneWayOutboundServers({
          outboundServers: fullOutbound,
          reads,
          localHostId: 'local',
          serverHostId: HOST_A
        }),
        unresolved: unresolvedOutboundProbeHosts({
          outboundServers: fullOutbound,
          reads,
          localHostId: 'local',
          serverHostId: HOST_A
        })
      }
    }

    const refresher = createUnresolvedProbeRefresher({
      schedule: clock.schedule,
      onRefresh: async (hosts) => {
        refreshed.push(hosts)
        // Simulate main-process probe settling on local for mac-a without any live host change.
        reads = new Map(reads)
        reads.set('local', {
          installationId: 'inst-mac',
          servers: [server('mac-a', 'key-a', true), server('mac-b', 'key-b', null)]
        })
      }
    })

    // Step 1: initial read has supported: null -> fail-closed gate withholds HOST_B, schedules retry for local.
    const initial = compute()
    expect(initial.verified).toEqual(new Map())
    expect(initial.unresolved).toEqual(['local'])

    refresher.sync(initial.unresolved)
    expect(clock.pending.size).toBe(1)

    // Step 2: first backoff timer fires -> probe settled -> outbound target now exposed and no further timer remains.
    expect(clock.fireNext()).toBe(UNRESOLVED_PROBE_RETRY_DELAYS_MS[0])
    await flushMicrotasks()

    const settled = compute()
    expect([...settled.verified]).toEqual([[HOST_B, 'a-to-b']])
    expect(settled.unresolved).toEqual([])
    expect(refreshed).toEqual([['local']])

    refresher.sync(settled.unresolved)
    expect(clock.pending.size).toBe(0)
    refresher.dispose()
  })

  it('keeps bidirectional peer withheld from outbound --on and routes via @client once peer probe settles', async () => {
    const clock = createManualClock()
    const refreshed: (readonly ExecutionHostId[])[] = []
    let reads = new Map<ExecutionHostId, PairedServerHostRead>([
      [
        'local',
        {
          installationId: 'inst-mac',
          servers: [server('mac-a', 'key-a', true), server('mac-b', 'key-b', true)]
        }
      ],
      [HOST_A, serverARead],
      [HOST_B, { installationId: 'inst-b', servers: [server('b-to-a', 'key-a', null)] }]
    ])

    const fullOutbound = outboundServersOfHost(reads.get('local'), reads.get(HOST_A), HOST_A)
    const initialUnresolved = unresolvedOutboundProbeHosts({
      outboundServers: fullOutbound,
      reads,
      localHostId: 'local',
      serverHostId: HOST_A
    })
    expect(initialUnresolved).toEqual([HOST_B])

    const refresher = createUnresolvedProbeRefresher({
      schedule: clock.schedule,
      onRefresh: async (hosts) => {
        refreshed.push(hosts)
        reads = new Map(reads)
        reads.set(HOST_B, {
          installationId: 'inst-b',
          servers: [server('b-to-a', 'key-a', true)]
        })
      }
    })

    refresher.sync(initialUnresolved)
    expect(clock.fireNext()).toBe(UNRESOLVED_PROBE_RETRY_DELAYS_MS[0])
    await flushMicrotasks()

    expect(refreshed).toEqual([[HOST_B]])
    expect(
      verifiedOneWayOutboundServers({
        outboundServers: fullOutbound,
        reads,
        localHostId: 'local',
        serverHostId: HOST_A
      })
    ).toEqual(new Map())
    expect([
      ...resolvePairedServerClients({
        reads,
        serverHostId: HOST_A,
        localHostId: 'local',
        environmentId: 'mac-a'
      })
    ]).toEqual([
      ['local', 'inst-mac'],
      [HOST_B, 'inst-b']
    ])

    const settledUnresolved = unresolvedOutboundProbeHosts({
      outboundServers: fullOutbound,
      reads,
      localHostId: 'local',
      serverHostId: HOST_A
    })
    expect(settledUnresolved).toEqual([])
    refresher.sync(settledUnresolved)
    expect(clock.pending.size).toBe(0)
    refresher.dispose()
  })

  it('caps retries with exponential backoff, skips resolved reads, and cancels cleanly on dispose', async () => {
    const clock = createManualClock()
    const firedDelays: number[] = []
    let calls = 0
    const refresher = createUnresolvedProbeRefresher({
      delaysMs: [100, 200, 400],
      schedule: clock.schedule,
      onRefresh: async () => {
        calls += 1
      }
    })

    // Empty unresolved list schedules nothing.
    refresher.sync([])
    expect(clock.pending.size).toBe(0)

    // Unresolved list retries at most delaysMs.length times, then stops.
    refresher.sync(['local'])
    refresher.sync(['local'])
    expect(clock.pending.size).toBe(1)

    while (clock.pending.size > 0) {
      const delay = clock.fireNext()
      if (delay !== null) {
        firedDelays.push(delay)
      }
      await flushMicrotasks()
    }
    expect(firedDelays).toEqual([100, 200, 400])
    expect(calls).toBe(3)
    expect(clock.pending.size).toBe(0)

    // Dispose during an in-flight refresh prevents any further scheduling.
    const inFlight = Promise.withResolvers<void>()
    const disposingRefresher = createUnresolvedProbeRefresher({
      delaysMs: [100, 200],
      schedule: clock.schedule,
      onRefresh: () => inFlight.promise
    })
    disposingRefresher.sync(['local'])
    expect(clock.fireNext()).toBe(100)
    disposingRefresher.dispose()
    inFlight.resolve()
    await flushMicrotasks()
    expect(clock.pending.size).toBe(0)
  })

  it('schedules the updated host set after an in-flight refresh finishes without stalling or duplicating timers', async () => {
    const HOST_C: ExecutionHostId = 'runtime:mac-c'
    const clock = createManualClock()
    const calls: (readonly ExecutionHostId[])[] = []
    const firstBatch = Promise.withResolvers<void>()
    let firstCall = true

    const refresher = createUnresolvedProbeRefresher({
      delaysMs: [100, 200],
      schedule: clock.schedule,
      onRefresh: (hosts) => {
        calls.push(hosts)
        if (firstCall) {
          firstCall = false
          return firstBatch.promise
        }
        return Promise.resolve()
      }
    })

    // Start refresh for [HOST_B, HOST_C].
    refresher.sync([HOST_B, HOST_C])
    expect(clock.fireNext()).toBe(100)
    expect(calls).toEqual([[HOST_B, HOST_C]])

    // While [HOST_B, HOST_C] is still in flight, HOST_B settles leaving [HOST_C]; repeated sync([HOST_C]) must not duplicate.
    refresher.sync([HOST_C])
    refresher.sync([HOST_C])
    expect(clock.pending.size).toBe(0)

    // Once the old in-flight refresh completes, [HOST_C] must be scheduled for its bounded retries.
    firstBatch.resolve()
    await flushMicrotasks()
    expect(clock.pending.size).toBe(1)

    const delaysForC: number[] = []
    while (clock.pending.size > 0) {
      const delay = clock.fireNext()
      if (delay !== null) {
        delaysForC.push(delay)
      }
      await flushMicrotasks()
    }
    expect(delaysForC).toEqual([100, 200])
    expect(calls).toEqual([[HOST_B, HOST_C], [HOST_C], [HOST_C]])
    refresher.dispose()

    // Clearing unresolved hosts to [] while a refresh is in flight schedules nothing on completion.
    const clearingBatch = Promise.withResolvers<void>()
    const clearingRefresher = createUnresolvedProbeRefresher({
      delaysMs: [100, 200],
      schedule: clock.schedule,
      onRefresh: () => clearingBatch.promise
    })
    clearingRefresher.sync([HOST_B, HOST_C])
    expect(clock.fireNext()).toBe(100)
    clearingRefresher.sync([])
    clearingBatch.resolve()
    await flushMicrotasks()
    expect(clock.pending.size).toBe(0)
    clearingRefresher.dispose()
  })

  it('retries live hosts with no stored snapshot after an initial read failure and skips completed hosts', async () => {
    const HOST_C: ExecutionHostId = 'runtime:mac-c'
    const store = createPairedServerHostStore<ExecutionHostId>()
    const localRead: PairedServerHostRead = {
      installationId: 'inst-mac',
      servers: [server('mac-a', 'key-a', true), server('mac-b', 'key-b', true)]
    }
    const calls: ExecutionHostId[] = []
    let failHostB = true

    const readHost = async (hostId: ExecutionHostId) => {
      calls.push(hostId)
      if (hostId === 'local') {
        return { read: localRead, complete: true }
      }
      if (hostId === HOST_A) {
        return { read: serverARead, complete: true }
      }
      if (hostId === HOST_B) {
        if (failHostB) {
          throw new Error('both RPCs failed')
        }
        return { read: { installationId: 'inst-b', servers: [] }, complete: true }
      }
      return { read: { installationId: 'inst-c', servers: [] }, complete: false }
    }

    // Initial reads: local & HOST_A complete, HOST_C incomplete, HOST_B rejects before any snapshot exists.
    await Promise.all([
      store.request('local', () => readHost('local')),
      store.request(HOST_A, () => readHost(HOST_A)),
      store.request(HOST_B, () => readHost(HOST_B)),
      store.request(HOST_C, () => readHost(HOST_C))
    ])
    expect(store.getEntry(HOST_B)).toBeUndefined()
    expect(store.getEntry(HOST_C)?.complete).toBe(false)
    expect(store.getEntry(HOST_A)?.complete).toBe(true)

    const liveHosts: readonly ExecutionHostId[] = ['local', HOST_A, HOST_B, HOST_C]
    const initialReads = store.getSnapshot()
    const fullOutbound = outboundServersOfHost(
      initialReads.get('local'),
      initialReads.get(HOST_A),
      HOST_A
    )
    expect(
      verifiedOneWayOutboundServers({
        outboundServers: fullOutbound,
        reads: initialReads,
        localHostId: 'local',
        serverHostId: HOST_A
      })
    ).toEqual(new Map())

    // Reopening @ retries absent HOST_B and incomplete HOST_C, while skipping completed local and HOST_A.
    calls.length = 0
    failHostB = false
    const toRefresh = hostsNeedingPairingRefresh(liveHosts, store.getEntry)
    expect(toRefresh).toEqual([HOST_B, HOST_C])
    await Promise.all(toRefresh.map((hostId) => store.request(hostId, () => readHost(hostId))))
    expect(calls).toEqual([HOST_B, HOST_C])

    // Once HOST_B recovers with a complete snapshot, outbound verification admits HOST_B and future @ reopens issue 0 RPCs for settled hosts.
    const recoveredReads = store.getSnapshot()
    expect([
      ...verifiedOneWayOutboundServers({
        outboundServers: fullOutbound,
        reads: recoveredReads,
        localHostId: 'local',
        serverHostId: HOST_A
      })
    ]).toEqual([[HOST_B, 'a-to-b']])
    expect(hostsNeedingPairingRefresh(['local', HOST_A, HOST_B], store.getEntry)).toEqual([])
  })
})
