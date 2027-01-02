import { describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { PairedLocalSplitLayout } from './paired-local-split-layout-codec'
import {
  createPairedLocalSplitLayoutStore,
  type PairedLocalSplitLayoutStorage
} from './paired-local-split-layout-storage'

const HOST = toRuntimeExecutionHostId('env-paired-1')

function createMemoryStorage(): PairedLocalSplitLayoutStorage & {
  raw: Map<string, string>
  writeCount: () => number
} {
  const raw = new Map<string, string>()
  let writes = 0
  return {
    raw,
    writeCount: () => writes,
    getItem: (key) => raw.get(key) ?? null,
    setItem: (key, value) => {
      writes += 1
      raw.set(key, value)
    },
    removeItem: (key) => {
      raw.delete(key)
    }
  }
}

function makeLayout(groupId: string, tabId: string, updatedAt: number): PairedLocalSplitLayout {
  return {
    groups: [{ id: groupId, tabIds: [tabId], activeTabId: tabId, recentTabIds: [tabId] }],
    groupLayout: { type: 'leaf', groupId },
    activeGroupId: groupId,
    updatedAt
  }
}

describe('paired-local-split-layout-storage multi-window and LRU integrity', () => {
  it('preserves another window writes when two stores share backing storage', () => {
    const storage = createMemoryStorage()
    const windowA = createPairedLocalSplitLayoutStore({ storage })
    const windowB = createPairedLocalSplitLayoutStore({ storage })

    // Both windows initially observe an empty envelope.
    expect(windowA.get(HOST, 'ws-x')).toBeNull()
    expect(windowB.get(HOST, 'ws-y')).toBeNull()

    windowA.set(HOST, 'ws-x', makeLayout('gx', 'tx', 100))
    windowB.set(HOST, 'ws-y', makeLayout('gy', 'ty', 200))

    const reloaded = createPairedLocalSplitLayoutStore({ storage })
    expect(reloaded.get(HOST, 'ws-x')?.groups.map((g) => g.id)).toEqual(['gx'])
    expect(reloaded.get(HOST, 'ws-y')?.groups.map((g) => g.id)).toEqual(['gy'])
    expect(windowA.get(HOST, 'ws-y')?.groups.map((g) => g.id)).toEqual(['gy'])
  })

  it('does not resurrect entries deleted by another window on subsequent writes', () => {
    const storage = createMemoryStorage()
    const windowA = createPairedLocalSplitLayoutStore({ storage })
    const windowB = createPairedLocalSplitLayoutStore({ storage })

    windowA.set(HOST, 'ws-x', makeLayout('gx', 'tx', 100))
    windowA.set(HOST, 'ws-y', makeLayout('gy', 'ty', 200))

    // Window B caches both X and Y.
    expect(windowB.get(HOST, 'ws-x')?.activeGroupId).toBe('gx')
    expect(windowB.get(HOST, 'ws-y')?.activeGroupId).toBe('gy')

    // Window A deletes X; Window B then saves Z without resurrecting X.
    expect(windowA.removeWorkspace(HOST, 'ws-x')).toBe(true)
    windowB.set(HOST, 'ws-z', makeLayout('gz', 'tz', 300))

    const reloaded = createPairedLocalSplitLayoutStore({ storage })
    expect(reloaded.get(HOST, 'ws-x')).toBeNull()
    expect(reloaded.get(HOST, 'ws-y')?.activeGroupId).toBe('gy')
    expect(reloaded.get(HOST, 'ws-z')?.activeGroupId).toBe('gz')
  })

  it('refreshes access recency on get and preserves LRU eviction order across reloads', () => {
    const storage = createMemoryStorage()
    let clock = 100
    const store = createPairedLocalSplitLayoutStore({
      storage,
      maxEntries: 2,
      now: () => clock
    })

    store.set(HOST, 'ws-a', makeLayout('ga', 'ta', 100))
    clock = 200
    store.set(HOST, 'ws-b', makeLayout('gb', 'tb', 200))

    // Using A refreshes recency without mutating structural updatedAt.
    clock = 250
    const usedA = store.get(HOST, 'ws-a')
    expect(usedA?.activeGroupId).toBe('ga')
    expect(usedA?.updatedAt).toBe(100)

    // Repeated reads of the already most-recent entry skip redundant storage writes.
    const writesAfterTouch = storage.writeCount()
    clock = 260
    expect(store.get(HOST, 'ws-a')?.activeGroupId).toBe('ga')
    expect(storage.writeCount()).toBe(writesAfterTouch)

    clock = 300
    store.set(HOST, 'ws-c', makeLayout('gc', 'tc', 300))

    expect(store.get(HOST, 'ws-b')).toBeNull()
    expect(store.get(HOST, 'ws-a')?.activeGroupId).toBe('ga')
    expect(store.get(HOST, 'ws-c')?.activeGroupId).toBe('gc')

    // Reloaded store preserves LRU order from storage (C was touched after A above, wait:
    // re-touch A then reload so A is most recent and C is evicted when D arrives).
    clock = 400
    expect(store.get(HOST, 'ws-a')?.activeGroupId).toBe('ga')

    clock = 500
    const reloaded = createPairedLocalSplitLayoutStore({
      storage,
      maxEntries: 2,
      now: () => clock
    })
    reloaded.set(HOST, 'ws-d', makeLayout('gd', 'td', 500))

    expect(reloaded.get(HOST, 'ws-c')).toBeNull()
    expect(reloaded.get(HOST, 'ws-a')?.activeGroupId).toBe('ga')
    expect(reloaded.get(HOST, 'ws-d')?.activeGroupId).toBe('gd')
  })

  it('enforces maxEntries immediately on load before any write', () => {
    const storage = createMemoryStorage()
    let clock = 100
    const writer = createPairedLocalSplitLayoutStore({
      storage,
      maxEntries: 5,
      now: () => clock
    })
    writer.set(HOST, 'ws-1', makeLayout('g1', 't1', 100))
    clock = 200
    writer.set(HOST, 'ws-2', makeLayout('g2', 't2', 200))
    clock = 300
    writer.set(HOST, 'ws-3', makeLayout('g3', 't3', 300))

    const tighter = createPairedLocalSplitLayoutStore({
      storage,
      maxEntries: 2,
      now: () => 400
    })
    expect(tighter.listWorkspaceIds(HOST).sort()).toEqual(['ws-2', 'ws-3'])
    expect(tighter.get(HOST, 'ws-1')).toBeNull()
    expect(tighter.get(HOST, 'ws-2')?.activeGroupId).toBe('g2')
    expect(tighter.get(HOST, 'ws-3')?.activeGroupId).toBe('g3')
  })
})
