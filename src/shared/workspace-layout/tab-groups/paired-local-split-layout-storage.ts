// Bounded, corruption-tolerant per-device persistence for paired workspace local split layouts.

import type { ExecutionHostId } from '../../execution-host/execution-host'
import { isPlainRecord } from '../../validation/plain-record'
import {
  parsePairedLocalSplitLayout,
  type PairedLocalSplitLayout
} from './paired-local-split-layout-codec'

export const PAIRED_LOCAL_SPLIT_LAYOUT_STORAGE_KEY = 'orca:paired-local-split-layouts:v1'
const STORAGE_VERSION = 1
const DEFAULT_MAX_ENTRIES = 250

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
  const allEntries: { hostId: string; workspaceId: string; updatedAt: number }[] = []
  for (const [hostId, workspaces] of byHost) {
    for (const [workspaceId, layout] of workspaces) {
      allEntries.push({ hostId, workspaceId, updatedAt: layout.updatedAt })
    }
  }
  if (allEntries.length <= maxEntries) {
    return
  }
  allEntries.sort((left, right) => left.updatedAt - right.updatedAt)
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

export function createPairedLocalSplitLayoutStore(options?: {
  storage?: PairedLocalSplitLayoutStorage | null
  storageKey?: string
  maxEntries?: number
}): PairedLocalSplitLayoutStore {
  const storageKey = options?.storageKey ?? PAIRED_LOCAL_SPLIT_LAYOUT_STORAGE_KEY
  const maxEntries = Math.max(1, options?.maxEntries ?? DEFAULT_MAX_ENTRIES)
  const resolveStorage = (): PairedLocalSplitLayoutStorage | null =>
    options && 'storage' in options ? (options.storage ?? null) : defaultBrowserStorage()

  let loaded = false
  let byHost = new Map<string, Map<string, PairedLocalSplitLayout>>()

  const ensureLoaded = (): void => {
    if (loaded) {
      return
    }
    loaded = true
    const storage = resolveStorage()
    if (!storage) {
      return
    }
    try {
      byHost = parseEnvelope(storage.getItem(storageKey))
      evictOldestEntries(byHost, maxEntries)
    } catch {
      byHost = new Map()
    }
  }

  const persist = (): void => {
    const storage = resolveStorage()
    if (!storage) {
      return
    }
    try {
      if (byHost.size === 0) {
        storage.removeItem(storageKey)
        return
      }
      const hosts: PersistedEnvelope['hosts'] = {}
      for (const [hostId, workspaces] of byHost) {
        if (workspaces.size > 0) {
          hosts[hostId] = Object.fromEntries(workspaces)
        }
      }
      const envelope: PersistedEnvelope = { version: STORAGE_VERSION, hosts }
      storage.setItem(storageKey, JSON.stringify(envelope))
    } catch {
      // Ignore quota or unavailable storage errors; in-memory state remains usable.
    }
  }

  return {
    get: (hostId, workspaceId) => {
      ensureLoaded()
      return byHost.get(hostId)?.get(workspaceId) ?? null
    },

    set: (hostId, workspaceId, layout) => {
      ensureLoaded()
      const parsed = parsePairedLocalSplitLayout(layout)
      if (!parsed) {
        return
      }
      let hostMap = byHost.get(hostId)
      if (!hostMap) {
        hostMap = new Map()
        byHost.set(hostId, hostMap)
      }
      hostMap.set(workspaceId, parsed)
      evictOldestEntries(byHost, maxEntries)
      persist()
    },

    removeWorkspace: (hostId, workspaceId) => {
      ensureLoaded()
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
      ensureLoaded()
      if (!byHost.delete(hostId)) {
        return false
      }
      persist()
      return true
    },

    pruneHostWorkspaces: (hostId, liveWorkspaceIds) => {
      ensureLoaded()
      const hostMap = byHost.get(hostId)
      if (!hostMap) {
        return false
      }
      let changed = false
      for (const workspaceId of hostMap.keys()) {
        if (!liveWorkspaceIds.has(workspaceId)) {
          hostMap.delete(workspaceId)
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
      ensureLoaded()
      const hostMap = byHost.get(hostId)
      return hostMap ? [...hostMap.keys()] : []
    },

    clear: () => {
      loaded = true
      byHost = new Map()
      persist()
    }
  }
}
