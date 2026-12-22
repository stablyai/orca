import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createColdBatchCoalescer,
  createPairedHostReadLimiter,
  PAIRED_READS_AT_ONCE
} from './paired-host-read-limiter'
import {
  createPairedServerHostStore,
  PAIRED_SERVER_HOST_STALE_MS
} from './paired-server-host-store'
import type { PairedServerHostRead } from './paired-server-host-match'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

afterEach(() => vi.useRealTimers())

describe('createPairedHostReadLimiter', () => {
  it('enforces 4-slot FIFO ceiling, runs priority first, and skips unwanted tasks', async () => {
    expect(PAIRED_READS_AT_ONCE).toBe(4)
    const limiter = createPairedHostReadLimiter(PAIRED_READS_AT_ONCE)
    const started: string[] = []
    const gates = new Map<string, ReturnType<typeof deferred<string>>>()
    let peak = 0

    const enqueue = (id: string, options?: { priority?: boolean; wanted?: () => boolean }) => {
      const gate = deferred<string>()
      gates.set(id, gate)
      return limiter.run(async () => {
        started.push(id)
        peak = Math.max(peak, limiter.active())
        return await gate.promise
      }, options)
    }

    const r1 = enqueue('n1')
    const r2 = enqueue('n2')
    const r3 = enqueue('n3')
    const r4 = enqueue('n4')
    let wantCancelled = true
    const rNormal = enqueue('n5')
    const rSkipped = enqueue('n6-skip', { wanted: () => wantCancelled })
    const rPrio1 = enqueue('p1', { priority: true })
    const rPrio2 = enqueue('p2', { priority: true })
    const rImmediateSkip = enqueue('skip-now', { wanted: () => false })

    expect(await rImmediateSkip).toBeUndefined()
    expect(started).toEqual(['n1', 'n2', 'n3', 'n4'])
    expect(limiter.active()).toBe(4)
    expect(limiter.pending()).toBe(4)

    wantCancelled = false
    for (const id of ['n1', 'n2', 'n3', 'n4']) {
      gates.get(id)!.resolve(`ok-${id}`)
    }
    await vi.waitFor(() => expect(started).toEqual(['n1', 'n2', 'n3', 'n4', 'p1', 'p2', 'n5']))
    expect(await rSkipped).toBeUndefined()
    expect(peak).toBe(4)

    for (const id of ['p1', 'p2', 'n5']) {
      gates.get(id)!.resolve(`ok-${id}`)
    }
    expect(await Promise.all([r1, r2, r3, r4, rPrio1, rPrio2, rNormal])).toEqual([
      'ok-n1',
      'ok-n2',
      'ok-n3',
      'ok-n4',
      'ok-p1',
      'ok-p2',
      'ok-n5'
    ])
    expect(limiter.active()).toBe(0)
    expect(limiter.pending()).toBe(0)
  })
})

describe('createColdBatchCoalescer', () => {
  it('flushes on first-paint timer, geometric waves 4->8->16->32, and drain', () => {
    vi.useFakeTimers()
    const flushedAt: number[] = []
    let seen = 0
    const coalescer = createColdBatchCoalescer({ onFlush: () => flushedAt.push(seen) })

    seen = 1
    coalescer.noteArrival(49)
    expect(flushedAt).toEqual([])
    vi.advanceTimersByTime(150)
    expect(flushedAt).toEqual([1])

    for (let i = 2; i <= 50; i++) {
      seen = i
      coalescer.noteArrival(50 - i)
      vi.advanceTimersByTime(500)
    }
    expect(flushedAt).toEqual([1, 4, 8, 16, 32, 50])

    flushedAt.length = 0
    coalescer.reset()
    seen = 1
    coalescer.noteArrival(5)
    coalescer.reset()
    vi.advanceTimersByTime(500)
    expect(flushedAt).toEqual([])
  })
})

describe('createPairedServerHostStore', () => {
  const sampleRead = (
    installationId: string,
    access: 'allowed' | 'dismissed' | null = 'allowed'
  ): PairedServerHostRead => ({
    installationId,
    servers: [
      { environmentId: 'env-1', serverName: 'Linux', serverKey: 'key-1', access, supported: true }
    ]
  })

  it('dedups single-flight reads, queues fresh re-read, enforces stale TTL, and updates access', async () => {
    let clock = 10_000
    const store = createPairedServerHostStore<string, { sourceId: number }>({
      canRead: (host) => host !== 'blocked',
      now: () => clock
    })
    const notifications = vi.fn()
    const unsubscribe = store.subscribe(notifications)

    const blockedRead = vi.fn(async () => ({ read: sampleRead('inst-b') }))
    await store.request('blocked', blockedRead)
    expect(blockedRead).not.toHaveBeenCalled()

    const first = deferred<{ read: PairedServerHostRead; meta: { sourceId: number } }>()
    const second = deferred<{ read: PairedServerHostRead; meta: { sourceId: number } }>()
    const read1 = vi.fn(() => first.promise)
    const read2 = vi.fn(() => second.promise)

    const p1 = store.request('h1', read1)
    const pDup = store.request('h1', vi.fn())
    void store.request('h1', read2, { fresh: true })
    expect(read1).toHaveBeenCalledTimes(1)
    expect(read2).not.toHaveBeenCalled()

    first.resolve({ read: sampleRead('inst-1', 'allowed'), meta: { sourceId: 1 } })
    await Promise.all([p1, pDup])
    expect(store.getEntry('h1')).toEqual({
      read: sampleRead('inst-1', 'allowed'),
      at: 10_000,
      complete: true,
      meta: { sourceId: 1 }
    })

    await vi.waitFor(() => expect(read2).toHaveBeenCalledTimes(1))
    second.resolve({ read: sampleRead('inst-1', 'dismissed'), meta: { sourceId: 2 } })
    await vi.waitFor(() => expect(store.getEntry('h1')?.meta?.sourceId).toBe(2))
    expect(store.getSnapshot().get('h1')?.servers[0]?.access).toBe('dismissed')

    clock += PAIRED_SERVER_HOST_STALE_MS - 1
    const skipped = vi.fn(async () => ({ read: sampleRead('inst-stale') }))
    await store.request('h1', skipped)
    expect(skipped).not.toHaveBeenCalled()

    const beforeAccess = notifications.mock.calls.length
    store.updateServerAccess('h1', 'env-1', 'allowed')
    expect(store.getSnapshot().get('h1')?.servers[0]?.access).toBe('allowed')
    expect(notifications).toHaveBeenCalledTimes(beforeAccess + 1)

    clock += 1
    let stillWanted = true
    const staleGate = deferred<{ read: PairedServerHostRead }>()
    const pStale = store.request('h1', () => staleGate.promise, { wanted: () => stillWanted })
    stillWanted = false
    staleGate.resolve({ read: sampleRead('inst-discarded') })
    await pStale
    expect(store.getEntry('h1')?.read.installationId).toBe('inst-1')

    await store.request('h2', async () => ({ read: sampleRead('inst-2'), complete: false }))
    const completeRead = vi.fn(async () => ({ read: sampleRead('inst-2b'), complete: true }))
    await store.request('h2', completeRead)
    expect(completeRead).toHaveBeenCalledTimes(1)
    expect(store.getEntry('h2')?.read.installationId).toBe('inst-2b')

    expect(store.deleteEntry('h2')).toBe(true)
    expect(store.getSnapshot().has('h2')).toBe(false)
    unsubscribe()
  })
})
