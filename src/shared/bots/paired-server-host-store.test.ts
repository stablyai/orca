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

  it('skips unobserved snapshots, prunes idle/inflight keys, and handles flight handoff', async () => {
    const [st, Orig, notes] = [createPairedServerHostStore<string>(), globalThis.Map, vi.fn()]
    let [maps, w1, w7, w8, aR, bR] = [0, true, true, true, 0, 0]
    const mk = (id: string) => ({ read: sampleRead(id) })
    const d = () => deferred<{ read: PairedServerHostRead }>()
    class CMap<K, V> extends Orig<K, V> {
      constructor(e?: readonly (readonly [K, V])[] | null) {
        super(e)
        maps += 1
      }
    }
    Reflect.set(globalThis, 'Map', CMap)
    try {
      await st.request('h1', async () => mk('i1'))
      await st.request('h2', async () => mk('i2'))
      const s = st.getSnapshot()
      expect(`${maps},${s.size},${st.getSnapshot() === s}`).toBe('1,2,true')
    } finally {
      Reflect.set(globalThis, 'Map', Orig)
    }
    const [g0, gA, gB, g7, g8] = [d(), d(), d(), d(), d()]
    const [g1, g2] = [deferred<{ read: PairedServerHostRead } | undefined>(), deferred<undefined>()]
    const [pLive, off] = [st.request('h3', () => g0.promise), st.subscribe(notes)]
    const pr = `${st.prune(new Set(['h1']))},${st.prune(new Set(['h1']))}`
    const k = `${!!st.getEntry('h1')},${!!st.getEntry('h2')},${notes.mock.calls.length}`
    void (expect(`${pr}|${k}`).toBe('1,0|true,false,1'), g0.resolve(mk('i3')), await pLive, off())
    const [yes, rA] = [{ wanted: () => true }, () => ((aR += 1), gA.promise)]
    const r4 = (_k: unknown, w: () => boolean) => g1.promise.then((r) => (w() ? r : undefined))
    const p1 = st.request('h4', r4, { wanted: () => w1, flightKey: 's' })
    const p2 = ((w1 = false), st.request('h4', async () => mk('fb'), { ...yes, flightKey: 's' }))
    const pA = st.request('h5', () => g2.promise, yes)
    const pR = st.request('h5', async () => mk('i5'), yes)
    const oA = { ...yes, flightKey: 'a' }
    const [pO1, pO2] = [st.request('h6', rA, oA), st.request('h6', rA, oA)]
    const pNew = st.request('h6', () => ((bR += 1), gB.promise), { ...yes, flightKey: 'b' })
    void (g1.resolve(mk('i4')), g2.resolve(undefined), gA.resolve(mk('iA')))
    await Promise.all([p1, p2, pA, pR, pO1, pO2])
    void (gB.resolve(mk('iB')), await pNew)
    const idOf = (x: string) => st.getEntry(x)?.read.installationId ?? '-'
    const pre = ['h3', 'h4', 'h5', 'h6'].map(idOf).join(',')
    await st.request('h7', async () => mk('i7'))
    await st.request('h8', async () => mk('i8'))
    const p7 = st.request('h7', () => g7.promise, { fresh: true, wanted: () => w7 })
    const p8 = st.request('h8', () => g8.promise, { fresh: true, wanted: () => w8 })
    ;[w7, w8] = [false, false]
    const [prInf, p8b] = [st.prune(new Set()), st.request('h8', async () => mk('i8f'), yes)]
    void (g7.resolve(mk('i7x')), g8.resolve(mk('i8b')), await Promise.all([p7, p8, p8b]))
    const got = `${pre}|${idOf('h7')},${idOf('h8')}|${aR},${bR},${prInf},${st.getSnapshot().size}`
    expect(got).toBe('i3,i4,i5,iB|-,i8b|1,1,5,1')
  })
})
