// Shared external store for per-host paired-server reads: single-flight dedup, stale TTL, and subscriptions.
import type { PairedServerListItem } from '../rpc-contract/paired-server-asks-params'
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

export type PairedServerHostStore<HostKey extends string, Meta = undefined> = {
  request(
    hostKey: HostKey,
    readHost: ReadHostFn<Meta>,
    options?: { fresh?: boolean; wanted?: () => boolean }
  ): Promise<void>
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
  const reading = new Map<HostKey, { p: Promise<void>; ws: (() => boolean)[]; ok: boolean }>()
  const readAgain = new Map<HostKey, { readHost: ReadHostFn<Meta>; wanted?: () => boolean }>()
  const listeners = new Set<() => void>()
  let snapshot: ReadonlyMap<HostKey, PairedServerHostRead> = new Map()
  let dirty = false

  const publish = (): void => {
    dirty = true
    listeners.forEach((listener) => listener())
  }

  const request = (
    hostKey: HostKey,
    readHost: ReadHostFn<Meta>,
    reqOptions?: { fresh?: boolean; wanted?: () => boolean },
    canRetry = true
  ): Promise<void> => {
    const fresh = reqOptions?.fresh === true
    const wanted = reqOptions?.wanted
    if ((options.canRead && !options.canRead(hostKey)) || (wanted && !wanted())) {
      return Promise.resolve()
    }
    const active = reading.get(hostKey)
    if (active) {
      active.ws.push(wanted ?? (() => true))
      if (fresh) {
        readAgain.set(hostKey, { readHost, wanted })
      }
      return active.p.then(() => {
        const cur = entries.get(hostKey)
        if (
          active.ok ||
          !canRetry ||
          wanted?.() === false ||
          (!fresh && cur && isFresh(cur, now()))
        ) {
          return
        }
        return request(hostKey, readHost, { fresh: fresh && !reading.has(hostKey), wanted }, false)
      })
    }
    const entry = entries.get(hostKey)
    if (!fresh && entry && isFresh(entry, now())) {
      return Promise.resolve()
    }
    const ws: (() => boolean)[] = [wanted ?? (() => true)]
    const anyWanted = () => ws.some((w) => w())
    const fl = { p: Promise.resolve(), ws, ok: false }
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
        if (reading.get(hostKey) === fl) {
          reading.delete(hostKey)
        }
        const pending = readAgain.get(hostKey)
        if (pending) {
          readAgain.delete(hostKey)
          void request(hostKey, pending.readHost, { fresh: true, wanted: pending.wanted })
        }
      })
    reading.set(hostKey, fl)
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
      let n = 0
      for (const k of entries.keys()) {
        if (!keepKeys.has(k) && !reading.has(k) && !readAgain.has(k) && entries.delete(k)) {
          n += 1
        }
      }
      if (n > 0) {
        publish()
      }
      return n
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
