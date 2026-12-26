// Shared external store for per-host paired-server reads: single-flight dedup, stale TTL, and subscriptions.
import type { PairedServerListItem } from '../../rpc-contract/paired-server-asks-params'
import type { PairedServerHostRead } from './paired-server-host-match'

export const PAIRED_SERVER_HOST_STALE_MS = 60_000

export type PairedServerHostStoreEntry<Meta = undefined> = {
  read: PairedServerHostRead
  at: number
  complete: boolean
  meta?: Meta
}

export type PairedServerHostReadOutput<Meta = undefined> = {
  read: PairedServerHostRead
  complete?: boolean
  meta?: Meta
}

type ReadHostFn<Meta> = (
  kept: PairedServerHostStoreEntry<Meta> | undefined,
  isWanted: () => boolean
) => Promise<PairedServerHostReadOutput<Meta> | undefined>

type RequestOptions = { fresh?: boolean; wanted?: () => boolean; flightKey?: string }
type Flight = { p: Promise<void>; ws: (() => boolean)[]; ok: boolean; fk?: string; sup?: boolean }
type Again<M> = { readHost: ReadHostFn<M>; wanted?: () => boolean; fk?: string }

export type PairedServerHostStore<HostKey extends string, Meta = undefined> = {
  request(hostKey: HostKey, readHost: ReadHostFn<Meta>, options?: RequestOptions): Promise<void>
  updateServerAccess(
    hostKey: HostKey,
    environmentId: string,
    access: PairedServerListItem['access']
  ): void
  getEntry(hostKey: HostKey): PairedServerHostStoreEntry<Meta> | undefined
  deleteEntry(hostKey: HostKey): boolean
  prune(keepKeys: ReadonlySet<HostKey>): number
  getSnapshot(): ReadonlyMap<HostKey, PairedServerHostRead>
  subscribe(listener: () => void): () => void
}

export function createPairedServerHostStore<HostKey extends string, Meta = undefined>(
  options: {
    staleMs?: number
    canRead?: (hostKey: HostKey) => boolean
    isFresh?: (entry: PairedServerHostStoreEntry<Meta>, now: number) => boolean
    onError?: (hostKey: HostKey, error: unknown) => void
    now?: () => number
  } = {}
): PairedServerHostStore<HostKey, Meta> {
  const staleMs = options.staleMs ?? PAIRED_SERVER_HOST_STALE_MS
  const now = options.now ?? Date.now
  const isFresh = options.isFresh ?? ((entry, ts) => entry.complete && ts - entry.at < staleMs)

  const entries = new Map<HostKey, PairedServerHostStoreEntry<Meta>>()
  const reading = new Map<HostKey, Flight>()
  const readAgain = new Map<HostKey, Again<Meta>>()
  const lastFk = new Map<HostKey, string | undefined>()
  const listeners = new Set<() => void>()
  let pendingPruneKeep: Set<HostKey> | null = null
  let snapshot: ReadonlyMap<HostKey, PairedServerHostRead> = new Map()
  let dirty = false

  const publish = (): void => {
    dirty = true
    listeners.forEach((listener) => listener())
  }

  const request = (
    hostKey: HostKey,
    readHost: ReadHostFn<Meta>,
    reqOptions?: RequestOptions,
    canRetry = true,
    keepLive = true
  ): Promise<void> => {
    const fresh = reqOptions?.fresh === true
    const wanted = reqOptions?.wanted
    const fk = reqOptions?.flightKey
    if ((options.canRead && !options.canRead(hostKey)) || (wanted && !wanted())) {
      return Promise.resolve()
    }
    void (keepLive && pendingPruneKeep?.add(hostKey))
    const active = reading.get(hostKey)
    if (active && active.fk === fk) {
      active.ws.push(wanted ?? (() => true))
      void (fresh && readAgain.set(hostKey, { readHost, wanted, fk }))
      return active.p.then(() => {
        const cur = entries.get(hostKey)
        const owned = !active.sup && lastFk.has(hostKey) && lastFk.get(hostKey) === fk
        const okCur = !fresh && cur && isFresh(cur, now())
        const skip = active.ok || !owned || !canRetry || wanted?.() === false || okCur
        const o = { fresh: fresh && !reading.has(hostKey), wanted, flightKey: fk }
        return skip ? undefined : request(hostKey, readHost, o, false)
      })
    }
    void (active && ((active.sup = true), readAgain.delete(hostKey)))
    const entry = entries.get(hostKey)
    if (!active && !fresh && entry && isFresh(entry, now())) {
      return Promise.resolve()
    }
    const ws: (() => boolean)[] = [wanted ?? (() => true)]
    const fl: Flight = { p: Promise.resolve(), ws, ok: false, fk }
    lastFk.set(hostKey, fk)
    reading.set(hostKey, fl)
    const anyWanted = () => reading.get(hostKey) === fl && ws.some((w) => w())
    fl.p = readHost(entry, anyWanted)
      .then((output) => {
        if (!output || !anyWanted()) {
          return
        }
        entries.set(hostKey, {
          read: output.read,
          at: now(),
          complete: output.complete ?? true,
          ...(output.meta !== undefined ? { meta: output.meta } : {})
        })
        fl.ok = true
        publish()
      })
      .catch((error: unknown) => {
        options.onError?.(hostKey, error)
      })
      .finally(() => {
        if (reading.get(hostKey) !== fl) {
          return
        }
        reading.delete(hostKey)
        const pending = readAgain.get(hostKey)
        if (pending && (readAgain.delete(hostKey), !pending.wanted || pending.wanted())) {
          const o = { fresh: true, wanted: pending.wanted, flightKey: pending.fk }
          return void request(hostKey, pending.readHost, o, true, false)
        }
        const drop = !fl.ok && pendingPruneKeep && !pendingPruneKeep.has(hostKey)
        void (drop && (lastFk.delete(hostKey), entries.delete(hostKey) && publish()))
        void (pendingPruneKeep && !reading.size && !readAgain.size && (pendingPruneKeep = null))
      })
    return fl.p
  }

  return {
    request: (hostKey, readHost, reqOptions) => request(hostKey, readHost, reqOptions),
    updateServerAccess(hostKey, environmentId, access) {
      const entry = entries.get(hostKey)
      if (!entry) {
        return
      }
      const servers = entry.read.servers.map((server) =>
        server.environmentId === environmentId ? { ...server, access } : server
      )
      entries.set(hostKey, { ...entry, read: { ...entry.read, servers } })
      publish()
    },
    getEntry: (hostKey) => entries.get(hostKey),
    deleteEntry(hostKey) {
      if (!entries.delete(hostKey)) {
        return false
      }
      publish()
      return true
    },
    prune(keepKeys) {
      let [n, skipped] = [0, false]
      const idle = (k: HostKey) => !reading.has(k) && !readAgain.has(k)
      for (const k of entries.keys()) {
        void (!keepKeys.has(k) && (idle(k) ? (n += entries.delete(k) ? 1 : 0) : (skipped = true)))
      }
      lastFk.forEach((_v, k) => void (!keepKeys.has(k) && idle(k) && lastFk.delete(k)))
      skipped ||= [...reading.keys()].some((k) => !keepKeys.has(k))
      pendingPruneKeep = skipped ? new Set(keepKeys) : null
      return n > 0 ? (publish(), n) : 0
    },
    getSnapshot() {
      if (dirty) {
        snapshot = new Map([...entries].map(([id, kept]) => [id, kept.read]))
        dirty = false
      }
      return snapshot
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
}
