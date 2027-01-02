// Bounded, multi-window-safe, corruption-tolerant per-device persistence for paired workspace local split layouts.

import type { ExecutionHostId } from '../../execution-host/execution-host'
import { isPlainRecord } from '../../validation/plain-record'
import {
  parsePairedLocalSplitLayout,
  type PairedLocalSplitLayout
} from './paired-local-split-layout-codec'

export const PAIRED_LOCAL_SPLIT_LAYOUT_STORAGE_KEY = 'orca:paired-local-split-layouts:v1'
const STORAGE_VERSION = 1
const DEFAULT_MAX_ENTRIES = 250
const DEFAULT_RECENCY_PERSIST_INTERVAL_MS = 60_000

export type PairedLocalSplitLayoutStorage = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}

type PairedLocalSplitLayoutStore = {
  get: (hostId: ExecutionHostId, workspaceId: string) => PairedLocalSplitLayout | null
  set: (hostId: ExecutionHostId, workspaceId: string, layout: PairedLocalSplitLayout) => void
  removeWorkspace: (hostId: ExecutionHostId, workspaceId: string) => boolean
  removeHost: (hostId: ExecutionHostId) => boolean
  pruneHostWorkspaces: (hostId: ExecutionHostId, liveWorkspaceIds: ReadonlySet<string>) => boolean
  listWorkspaceIds: (hostId: ExecutionHostId) => string[]
  flush: () => void
  clear: () => void
}

type PersistedEnvelope = {
  version: number
  hosts: Record<string, Record<string, PairedLocalSplitLayout>>
}

function defaultBrowserStorage(): PairedLocalSplitLayoutStorage | null {
  try {
    return globalThis.localStorage !== undefined ? globalThis.localStorage : null
  } catch {
    return null
  }
}

function recencyOf(layout: PairedLocalSplitLayout): number {
  return layout.accessedAt ?? layout.updatedAt
}

function maxRecency(byHost: Map<string, Map<string, PairedLocalSplitLayout>>): number {
  let max = Number.NEGATIVE_INFINITY
  for (const workspaces of byHost.values()) {
    for (const layout of workspaces.values()) {
      const value = recencyOf(layout)
      if (value > max) {
        max = value
      }
    }
  }
  return max
}

function isStrictlyMostRecent(
  byHost: Map<string, Map<string, PairedLocalSplitLayout>>,
  targetHostId: string,
  targetWorkspaceId: string,
  targetRecency: number
): boolean {
  for (const [hostId, workspaces] of byHost) {
    for (const [workspaceId, layout] of workspaces) {
      if (hostId === targetHostId && workspaceId === targetWorkspaceId) {
        continue
      }
      if (recencyOf(layout) >= targetRecency) {
        return false
      }
    }
  }
  return true
}

function parseEnvelope(rawText: string | null): Map<string, Map<string, PairedLocalSplitLayout>> {
  const byHost = new Map<string, Map<string, PairedLocalSplitLayout>>()
  if (!rawText) {
    return byHost
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return byHost
  }
  if (
    !isPlainRecord(parsed) ||
    parsed.version !== STORAGE_VERSION ||
    !isPlainRecord(parsed.hosts)
  ) {
    return byHost
  }
  for (const [hostId, rawWorkspaces] of Object.entries(parsed.hosts)) {
    if (!hostId || !isPlainRecord(rawWorkspaces)) {
      continue
    }
    const workspaceMap = new Map<string, PairedLocalSplitLayout>()
    for (const [workspaceId, rawLayout] of Object.entries(rawWorkspaces)) {
      if (!workspaceId) {
        continue
      }
      const layout = parsePairedLocalSplitLayout(rawLayout)
      if (layout) {
        workspaceMap.set(workspaceId, layout)
      }
    }
    if (workspaceMap.size > 0) {
      byHost.set(hostId, workspaceMap)
    }
  }
  return byHost
}

function evictOldestEntries(
  byHost: Map<string, Map<string, PairedLocalSplitLayout>>,
  maxEntries: number
): void {
  const allEntries: {
    hostId: string
    workspaceId: string
    recency: number
    updatedAt: number
  }[] = []
  for (const [hostId, workspaces] of byHost) {
    for (const [workspaceId, layout] of workspaces) {
      allEntries.push({
        hostId,
        workspaceId,
        recency: recencyOf(layout),
        updatedAt: layout.updatedAt
      })
    }
  }
  if (allEntries.length <= maxEntries) {
    return
  }
  allEntries.sort((left, right) => left.recency - right.recency || left.updatedAt - right.updatedAt)
  const excess = allEntries.length - maxEntries
  for (let i = 0; i < excess; i += 1) {
    const victim = allEntries[i]!
    const hostMap = byHost.get(victim.hostId)
    if (!hostMap) {
      continue
    }
    hostMap.delete(victim.workspaceId)
    if (hostMap.size === 0) {
      byHost.delete(victim.hostId)
    }
  }
}

type PendingRecencyEntry = {
  hostId: string
  workspaceId: string
  accessedAt: number
}

function pendingKey(hostId: string, workspaceId: string): string {
  return `${hostId}\0${workspaceId}`
}

function mergePendingRecency(
  byHost: Map<string, Map<string, PairedLocalSplitLayout>>,
  pendingAccessedAt: Map<string, PendingRecencyEntry>,
  maxEntries: number
): void {
  for (const [key, pending] of pendingAccessedAt) {
    const hostMap = byHost.get(pending.hostId)
    const entry = hostMap?.get(pending.workspaceId)
    if (!entry || recencyOf(entry) >= pending.accessedAt) {
      // Entry was removed by another window or already has newer recency on disk.
      pendingAccessedAt.delete(key)
      continue
    }
    hostMap!.set(pending.workspaceId, { ...entry, accessedAt: pending.accessedAt })
  }
  evictOldestEntries(byHost, maxEntries)
  for (const [key, pending] of pendingAccessedAt) {
    if (!byHost.get(pending.hostId)?.has(pending.workspaceId)) {
      pendingAccessedAt.delete(key)
    }
  }
}

function serializeEnvelope(byHost: Map<string, Map<string, PairedLocalSplitLayout>>): string {
  const hosts: PersistedEnvelope['hosts'] = {}
  for (const [hostId, workspaces] of byHost) {
    if (workspaces.size > 0) {
      hosts[hostId] = Object.fromEntries(workspaces)
    }
  }
  const envelope: PersistedEnvelope = { version: STORAGE_VERSION, hosts }
  return JSON.stringify(envelope)
}

export function createPairedLocalSplitLayoutStore(options?: {
  storage?: PairedLocalSplitLayoutStorage | null
  storageKey?: string
  maxEntries?: number
  now?: () => number
  recencyPersistIntervalMs?: number
}): PairedLocalSplitLayoutStore {
  const storageKey = options?.storageKey ?? PAIRED_LOCAL_SPLIT_LAYOUT_STORAGE_KEY
  const maxEntries = Math.max(1, options?.maxEntries ?? DEFAULT_MAX_ENTRIES)
  const clock = options?.now ?? Date.now
  const recencyPersistIntervalMs = Math.max(
    0,
    options?.recencyPersistIntervalMs ?? DEFAULT_RECENCY_PERSIST_INTERVAL_MS
  )
  const usesDefaultBrowserStorage = !(options && 'storage' in options)
  const resolveStorage = (): PairedLocalSplitLayoutStorage | null =>
    usesDefaultBrowserStorage ? defaultBrowserStorage() : (options?.storage ?? null)

  let loaded = false
  let lastRawText: string | null = null
  let byHost = new Map<string, Map<string, PairedLocalSplitLayout>>()
  const pendingAccessedAt = new Map<string, PendingRecencyEntry>()
  let lastPersistedAt: number | null = null
  let pagehideBound = false

  const syncFromStorage = (): void => {
    const storage = resolveStorage()
    if (!storage) {
      loaded = true
      lastPersistedAt ??= clock()
      return
    }
    try {
      const rawText = storage.getItem(storageKey)
      if (loaded && rawText === lastRawText) {
        return
      }
      loaded = true
      lastRawText = rawText
      lastPersistedAt ??= clock()
      byHost = parseEnvelope(rawText)
      mergePendingRecency(byHost, pendingAccessedAt, maxEntries)
    } catch {
      loaded = true
      lastPersistedAt ??= clock()
    }
  }

  const persist = (): void => {
    pendingAccessedAt.clear()
    lastPersistedAt = clock()
    const storage = resolveStorage()
    if (!storage) {
      return
    }
    try {
      if (byHost.size === 0) {
        storage.removeItem(storageKey)
        lastRawText = null
        return
      }
      const serialized = serializeEnvelope(byHost)
      storage.setItem(storageKey, serialized)
      lastRawText = serialized
    } catch {
      // Ignore quota or unavailable storage errors; in-memory state remains usable.
    }
  }

  const flush = (): void => {
    if (pendingAccessedAt.size === 0) {
      return
    }
    syncFromStorage()
    if (pendingAccessedAt.size === 0) {
      return
    }
    persist()
  }

  const ensurePagehideFlush = (): void => {
    if (pagehideBound || !usesDefaultBrowserStorage) {
      return
    }
    const addEventListener = globalThis.addEventListener
    if (typeof addEventListener !== 'function') {
      return
    }
    pagehideBound = true
    addEventListener('pagehide', flush)
  }

  const nextRecency = (floor: number): number => {
    const currentMax = maxRecency(byHost)
    return Number.isFinite(currentMax) ? Math.max(floor, currentMax + 1) : floor
  }

  return {
    get: (hostId, workspaceId) => {
      syncFromStorage()
      const hostMap = byHost.get(hostId)
      const entry = hostMap?.get(workspaceId) ?? null
      if (!entry) {
        return null
      }
      let result = entry
      const currentRecency = recencyOf(entry)
      if (!isStrictlyMostRecent(byHost, hostId, workspaceId, currentRecency)) {
        const accessedAt = nextRecency(Math.max(clock(), currentRecency))
        result = { ...entry, accessedAt }
        hostMap!.set(workspaceId, result)
        pendingAccessedAt.set(pendingKey(hostId, workspaceId), {
          hostId,
          workspaceId,
          accessedAt
        })
        ensurePagehideFlush()
      }
      if (
        pendingAccessedAt.size > 0 &&
        lastPersistedAt !== null &&
        clock() - lastPersistedAt >= recencyPersistIntervalMs
      ) {
        persist()
      }
      return result
    },

    set: (hostId, workspaceId, layout) => {
      syncFromStorage()
      const parsed = parsePairedLocalSplitLayout(layout)
      if (!parsed) {
        return
      }
      const accessedAt = nextRecency(Math.max(clock(), recencyOf(parsed)))
      let hostMap = byHost.get(hostId)
      if (!hostMap) {
        hostMap = new Map()
        byHost.set(hostId, hostMap)
      }
      hostMap.set(workspaceId, { ...parsed, accessedAt })
      pendingAccessedAt.delete(pendingKey(hostId, workspaceId))
      evictOldestEntries(byHost, maxEntries)
      persist()
    },

    removeWorkspace: (hostId, workspaceId) => {
      pendingAccessedAt.delete(pendingKey(hostId, workspaceId))
      syncFromStorage()
      const hostMap = byHost.get(hostId)
      if (!hostMap?.delete(workspaceId)) {
        return false
      }
      if (hostMap.size === 0) {
        byHost.delete(hostId)
      }
      persist()
      return true
    },

    removeHost: (hostId) => {
      for (const [key, pending] of pendingAccessedAt) {
        if (pending.hostId === hostId) {
          pendingAccessedAt.delete(key)
        }
      }
      syncFromStorage()
      if (!byHost.delete(hostId)) {
        return false
      }
      persist()
      return true
    },

    pruneHostWorkspaces: (hostId, liveWorkspaceIds) => {
      syncFromStorage()
      const hostMap = byHost.get(hostId)
      if (!hostMap) {
        return false
      }
      let changed = false
      for (const workspaceId of hostMap.keys()) {
        if (!liveWorkspaceIds.has(workspaceId)) {
          hostMap.delete(workspaceId)
          pendingAccessedAt.delete(pendingKey(hostId, workspaceId))
          changed = true
        }
      }
      if (hostMap.size === 0) {
        byHost.delete(hostId)
      }
      if (changed) {
        persist()
      }
      return changed
    },

    listWorkspaceIds: (hostId) => {
      syncFromStorage()
      const hostMap = byHost.get(hostId)
      return hostMap ? [...hostMap.keys()] : []
    },

    flush,

    clear: () => {
      loaded = true
      byHost = new Map()
      persist()
    }
  }
}
