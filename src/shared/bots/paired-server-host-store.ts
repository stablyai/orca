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
  kept: PairedServerHostStoreEntry<Meta> | undefined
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
  const reading = new Map<HostKey, Promise<void>>()
  const readAgain = new Map<HostKey, { readHost: ReadHostFn<Meta>; wanted?: () => boolean }>()
  const listeners = new Set<() => void>()
  let snapshot: ReadonlyMap<HostKey, PairedServerHostRead> = new Map()

  const publish = (): void => {
    snapshot = new Map([...entries].map(([id, kept]) => [id, kept.read]))
    listeners.forEach((listener) => listener())
  }

  const request: PairedServerHostStore<HostKey, Meta>['request'] = (
    hostKey,
    readHost,
    reqOptions
  ) => {
    const fresh = reqOptions?.fresh === true
    const wanted = reqOptions?.wanted
    if ((options.canRead && !options.canRead(hostKey)) || (wanted && !wanted())) {
      return Promise.resolve()
    }
    const active = reading.get(hostKey)
    if (active) {
      if (fresh) {
        readAgain.set(hostKey, { readHost, wanted })
      }
      return active
    }
    const entry = entries.get(hostKey)
    if (!fresh && entry && isFresh(entry, now())) {
      return Promise.resolve()
    }
    let flight!: Promise<void>
    flight = readHost(entry)
      .then((output) => {
        if (!output || (wanted && !wanted())) {
          return
        }
        entries.set(hostKey, {
          read: output.read,
          at: now(),
          complete: output.complete ?? true,
          ...(output.meta !== undefined ? { meta: output.meta } : {})
        })
        publish()
      })
      .catch((error: unknown) => {
        options.onError?.(hostKey, error)
      })
      .finally(() => {
        if (reading.get(hostKey) === flight) {
          reading.delete(hostKey)
        }
        const pending = readAgain.get(hostKey)
        if (pending) {
          readAgain.delete(hostKey)
          void request(hostKey, pending.readHost, { fresh: true, wanted: pending.wanted })
        }
      })
    reading.set(hostKey, flight)
    return flight
  }

  return {
    request,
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
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
}
