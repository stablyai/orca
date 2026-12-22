import { afterAll, describe, expect, it } from 'vitest'
import { createAppStoreLintHarness } from './app-store-performance-lint-harness.mjs'

const { lintSnippet, cleanup } = createAppStoreLintHarness()

describe('app-store-performance oxlint rules (edge cases)', () => {
  afterAll(() => {
    cleanup()
  })

  it('guards against recursive flatMap cycles, non-array flatMap objects, chained/Object.entries/aliased allocations, useCallback/casts, conditional equality, key aliases, SliceSet/captured snapshots, and destructured React dispatchers', () => {
    const safeEdge = lintSnippet(
      'src/renderer/src/components/sidebar/workspace-card/safe-edge.tsx',
      `
import type React from 'react'
import { useAppStore } from '@/store'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'

function parts(id: string): string[] {
  return id.includes('/') ? id.split('/').flatMap(parts) : [id]
}

export function Safe({ id }: { id: string }) {
  const a = useAppStoreKey('repos', useShallow((repos) => repos.flatMap((r) => parts(r.id))))
  const b = useAppStore((s) => (s.activeWorktreeId ? s.getKnownWorktreeById(s.activeWorktreeId) : null))
  return [a, b]
}

export function destructuredReact({
  setState,
  get
}: {
  setState: React.Dispatch<React.SetStateAction<{ flag: boolean }>>
  get: () => { flag: boolean }
}) {
  setState((prev) => ({ ...prev, flag: !get().flag }))
}
`
    )
    expect(safeEdge).toEqual([])

    const badEdge = lintSnippet(
      'src/renderer/src/components/bad-edge-r2.tsx',
      `
import { useCallback } from 'react'
import { shallow, useShallow } from '@/store/shallow'
import { useAppStoreKey, useAppStoreKeys2 } from '@/store/use-app-store-keys'

const ACTION_KEY = 'openModal' as const
const HOT_KEY = 'tabsByWorktree' as const

export function BadR2({ enabled }: { enabled: boolean }) {
  const a = useAppStoreKeys2('repos', 'settings', (repos) => repos.flatMap((r) => ({ id: r.id })), shallow)
  const b = useAppStoreKeys2('repos', 'settings', (repos) => repos.map((r) => ({ id: r.id })).filter(Boolean), shallow)
  const c = useAppStoreKey('repos', useShallow((repos) => Object.entries(repos)))
  const d = useAppStoreKey('repos', (repos) => {
    const ids = repos.map((r) => r.id)
    return ids
  })
  const e = useAppStoreKey('repos', useShallow((repos) => {
    const ids = repos.map((r) => r.id)
    return { ids }
  }))
  const f = useAppStoreKey('repos', useCallback((r) => r.map((x) => x.id), []))
  const g = useAppStoreKeys2('settings', 'activeModal', (s, m) => [s, m], enabled ? shallow : Object.is)
  const h = useAppStoreKeys2('tabsByWorktree', 'settings', (map, s) => [map, s] as const, shallow)
  const i = useAppStoreKey(ACTION_KEY)
  const j = useAppStoreKey(HOT_KEY)
  return [a, b, c, d, e, f, g, h, i, j]
}
`
    )
    expect(badEdge.map((d) => d.code).toSorted()).toEqual(
      [
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-fresh-selector-result)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-fresh-selector-result)',
        'app-store-performance(no-fresh-selector-result)',
        'app-store-performance(no-whole-hot-map-selector)',
        'app-store-performance(no-action-selector)',
        'app-store-performance(no-whole-hot-map-selector)'
      ].toSorted()
    )

    const storeR2 = lintSnippet(
      'src/renderer/src/store/slices/r2-spread.ts',
      `
import type React from 'react'
type JiraSliceSet = (partial: any) => void

export function update(set: JiraSliceSet) {
  set((s: any) => ({ ...s, sortEpoch: 1 }))
}

export function createSlice(set: any, get: any) {
  return {
    run: () => {
      const snapshot = get()
      set((s: any) => ({ ...snapshot, sortEpoch: s.sortEpoch + 1 }))
    }
  }
}

export function uiHelper({
  setState,
  get
}: {
  setState: React.Dispatch<React.SetStateAction<{ flag: boolean }>>
  get: () => { flag: boolean }
}) {
  setState((prev) => ({ ...prev, flag: !get().flag }))
}
`
    )
    expect(storeR2.map((d) => d.code)).toEqual([
      'app-store-performance(no-full-state-spread-in-set)',
      'app-store-performance(no-full-state-spread-in-set)'
    ])
  })

  it('catches module fallback selectors, .slice/.sort chains, helper local consts, (get, set)/args.set, useCallback aliases, equality aliases, while allowing memoized caches, ?? comparators, and flatMap(Object.keys/values)', () => {
    const r3Bad = lintSnippet(
      'src/renderer/src/components/sidebar/workspace-card/bad-r3.tsx',
      `
import { useCallback } from 'react'
import { useAppStore } from '@/store'
import { shallow, useShallow } from '@/store/shallow'
import { useAppStoreKey, useAppStoreKeys2 } from '@/store/use-app-store-keys'

const selectIds = (s: any) => s.settings?.wslDriveLegacyGitRepoIds ?? []

function view(repos: any[]) {
  const ids = repos.map((r) => r.id)
  return { ids }
}

function idsOf(repos: any[]) {
  const ids = repos.map((r) => r.id)
  return ids
}

export function BadR3({ id, enabled }: { id: string; enabled: boolean }) {
  const a = useAppStore(selectIds)
  const b = useAppStoreKey('repos', (rs) => rs.map((r) => r.id).slice(0, 10))
  const c = useAppStoreKey('repos', useShallow((rs) => rs.map((r) => ({ id: r.id })).sort()))
  const d = useAppStoreKey('repos', useShallow((rs) => view(rs)))
  const e = useAppStoreKey('repos', (rs) => idsOf(rs))
  const f = useAppStore(useCallback((s: any) => s.notificationsMutedByWorktree?.[id], [id]))
  const selectMapped = useCallback((rs: any[]) => rs.map((r) => r.id), [])
  const g = useAppStoreKey('repos', selectMapped)
  const eq = enabled ? shallow : Object.is
  const h = useAppStoreKeys2('settings', 'activeModal', (s, m) => [s, m], eq)
  const i = useAppStoreKey('repos', useShallow((rs) => rs.flatMap((r) => Object.entries(r))))
  return [a, b, c, d, e, f, g, h, i]
}
`
    )
    expect(r3Bad.map((d) => d.code).toSorted()).toEqual(
      [
        'app-store-performance(no-fresh-selector-result)',
        'app-store-performance(prefer-key-scoped-selector)',
        'app-store-performance(no-fresh-selector-result)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-fresh-selector-result)',
        'app-store-performance(prefer-key-scoped-selector)',
        'app-store-performance(no-fresh-selector-result)',
        'app-store-performance(no-fresh-selector-result)',
        'app-store-performance(no-nested-fresh-under-shallow)'
      ].toSorted()
    )

    const r3Good = lintSnippet(
      'src/renderer/src/components/good-r3.tsx',
      `
import { useAppStore } from '@/store'
import { shallow, useShallow } from '@/store/shallow'
import { useAppStoreKey, useAppStoreKeys2 } from '@/store/use-app-store-keys'

let cachedRows: readonly string[] | null = null
function selectCachedRows(s: any) {
  if (cachedRows) {
    return cachedRows
  }
  const rows = s.repos.map((r: any) => r.id)
  cachedRows = rows
  return rows
}

const customEq = (a: unknown, b: unknown) => a === b

export function GoodR3({ enabled }: { enabled: boolean }) {
  const a = useAppStore(selectCachedRows)
  const b = useAppStoreKey('activeWorktreeId', (id) => id?.slice(0, 8))
  const c = useAppStoreKeys2(
    'settings',
    'activeModal',
    (s, m) => [s, m],
    (enabled ? customEq : undefined) ?? shallow
  )
  const d = useAppStoreKey('repos', useShallow((rs) => rs.flatMap((r) => Object.keys(r))))
  const e = useAppStoreKey('repos', useShallow((rs) => rs.flatMap((r) => Object.values(r))))
  return [a, b, c, d, e]
}
`
    )
    expect(r3Good).toEqual([])

    const storeR3 = lintSnippet(
      'src/renderer/src/store/slices/r3-spread.ts',
      `
export function teardown(
  get: () => any,
  set: (patch: (state: any) => Partial<any>) => void
) {
  set((state) => ({ ...state, sortEpoch: 1 }))
}

export function reconcile(args: {
  set: Parameters<StateCreator<AppState>>[0]
  get: Parameters<StateCreator<AppState>>[1]
}) {
  args.set((state) => ({ ...state, sortEpoch: 2 }))
  args.set({ ...args.get(), sortEpoch: 3 })
}

export function validMap(map: Map<string, number>) {
  map.set('a', 1)
}
`
    )
    expect(storeR3.map((d) => d.code)).toEqual([
      'app-store-performance(no-full-state-spread-in-set)',
      'app-store-performance(no-full-state-spread-in-set)',
      'app-store-performance(no-full-state-spread-in-set)'
    ])
  })

  it('catches uncached/conditional cache writes, chained helper allocations, StoreApi/TerminalStoreSet spreads, aliased useCallback, and flatMap(Object.entries) while allowing cached helper/nested results and (enabled && sameIds) || shallow', () => {
    const r4Bad = lintSnippet(
      'src/renderer/src/components/bad-r4.tsx',
      `
import { useCallback as useCb } from 'react'
import { useAppStore } from '@/store'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'

let cached: { repos: any[]; ids: string[] } | null = null
function selectIds(s: any) {
  if (!s.repos.length) return []
  if (cached?.repos === s.repos) return cached.ids
  const ids = s.repos.map((r: any) => r.id)
  cached = { repos: s.repos, ids }
  return ids
}

function idsOf(rs: any[]) {
  const ids = rs.map((r) => r.id)
  return ids
}

export function BadR4() {
  const a = useAppStore(selectIds)
  const b = useAppStoreKey('repos', useShallow((rs) => {
    const ids = idsOf(rs)
    return { ids }
  }))
  const select = useCb((rs: any[]) => rs.map((r) => r.id), [])
  const c = useAppStoreKey('repos', select)
  const d = useAppStoreKey('repos', useShallow((rs) => rs.flatMap(Object.entries)))
  return [a, b, c, d]
}
`
    )
    expect(r4Bad.map((d) => d.code).toSorted()).toEqual(
      [
        'app-store-performance(no-fresh-selector-result)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-fresh-selector-result)',
        'app-store-performance(no-nested-fresh-under-shallow)'
      ].toSorted()
    )

    const r4Good = lintSnippet(
      'src/renderer/src/components/good-r4.tsx',
      `
import { shallow, useShallow } from '@/store/shallow'
import { useAppStoreKey, useAppStoreKeys2 } from '@/store/use-app-store-keys'

const sameIds = (a: string[], b: string[]) => a.length === b.length

export function GoodR4({ enabled }: { enabled: boolean }) {
  const eq = (enabled && sameIds) || shallow
  const a = useAppStoreKeys2('repos', 'activeRepoId', (rs, id) => rs.filter((r) => r.id !== id).map((r) => r.id), eq)
  const b = useAppStoreKey('repos', useShallow((rs) => rs.flatMap(Object.keys)))
  const c = useAppStoreKey('repos', useShallow((rs) => rs.flatMap(Object.values)))
  return [a, b, c]
}
`
    )
    expect(r4Good).toEqual([])

    const storeR4 = lintSnippet(
      'src/renderer/src/store/slices/r4-spread.ts',
      `
export function update(api: StoreApi<AppState>) {
  api.setState({ ...api.getState(), sortEpoch: 1 })
}

export function updateTerminal(set: TerminalStoreSet) {
  set((s: any) => ({ ...s, sortEpoch: 2 }))
}
`
    )
    expect(storeR4.map((d) => d.code)).toEqual([
      'app-store-performance(no-full-state-spread-in-set)',
      'app-store-performance(no-full-state-spread-in-set)'
    ])

    const r5Edge = lintSnippet(
      'src/renderer/src/components/r5-edge.tsx',
      `
import { useAppStore } from '@/store'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'

function idsOf(rs: any[]) {
  const ids = rs.map((r) => r.id)
  return ids
}

let cachedObj: { repos: any[]; ids: string[] } | null = null
function selectCachedHelperObj(s: any) {
  if (cachedObj?.repos === s.repos) return cachedObj.ids
  const ids = idsOf(s.repos)
  cachedObj = { repos: s.repos, ids }
  return ids
}

const cachedMap = new WeakMap<any[], string[]>()
function selectCachedHelperMap(s: any) {
  const hit = cachedMap.get(s.repos)
  if (hit) return hit
  const ids = idsOf(s.repos)
  cachedMap.set(s.repos, ids)
  return ids
}

let condCached: { repos: any[]; ids: string[] } | null = null
function selectConditionallyCached(s: any) {
  if (condCached?.repos === s.repos) return condCached.ids
  const ids = s.repos.map((r: any) => r.id)
  if (ids.length) condCached = { repos: s.repos, ids }
  return ids
}

let ternaryCached: { repos: any[]; ids: string[] } | null = null
function selectTernaryCached(s: any) {
  if (ternaryCached?.repos === s.repos) return ternaryCached.ids
  const ids = idsOf(s.repos)
  ternaryCached = ids.length ? { repos: s.repos, ids } : null
  return ids
}

function rowsOf(rs: any[]) {
  return rs.map((r) => ({ id: r.id }))
}

const shallowCache = new WeakMap<any[], string[]>()
function selectCachedNested(s: any) {
  const hit = shallowCache.get(s.repos)
  if (hit) return { ids: hit, active: s.activeRepoId }
  const ids = idsOf(s.repos)
  shallowCache.set(s.repos, ids)
  return { ids, active: s.activeRepoId }
}

function selectPrebuiltCachedNested(s: any) {
  const ids = shallowCache.get(s.repos) ?? s.repos.map((r: any) => r.id)
  const result = { ids, active: s.activeRepoId }
  shallowCache.set(s.repos, ids)
  return result
}

function selectCachedMemberResult(s: any) {
  const result = {
    ids: shallowCache.get(s.repos) ?? s.repos.map((r: any) => r.id),
    active: s.activeRepoId
  }
  shallowCache.set(s.repos, result.ids)
  return result
}

function selectUncachedSibling(s: any) {
  const result = {
    names: s.repos.map((r: any) => r.name),
    ids: shallowCache.get(s.repos) ?? s.repos.map((r: any) => r.id)
  }
  shallowCache.set(s.repos, result.ids)
  return result
}

const pinnedRows = [{ id: 'all' }]
const memoRowCache = new WeakMap<any[], { id: string }[]>()
function memoRows(rs: any[]) {
  const hit = memoRowCache.get(rs)
  if (hit) return hit
  const rows = rs.map((r) => ({ id: r.id }))
  memoRowCache.set(rs, rows)
  return rows
}

export function R5Edge() {
  const ok1 = useAppStore(selectCachedHelperObj)
  const ok2 = useAppStore(selectCachedHelperMap)
  const ok3 = useAppStore(useShallow(selectCachedNested))
  const ok4 = useAppStore(useShallow(selectPrebuiltCachedNested))
  const ok5 = useAppStore(useShallow(selectCachedMemberResult))
  const ok6 = useAppStoreKey('agentStatusByPaneKey', useShallow((m) => Array.from(m.values())))
  const ok7 = useAppStoreKey('repos', useShallow((rs) => pinnedRows.concat(memoRows(rs))))
  const ok8 = useAppStoreKey('repos', useShallow((rs) => rs.slice(0, 5)))
  const bad1 = useAppStore(selectConditionallyCached)
  const bad2 = useAppStore(selectTernaryCached)
  const bad3 = useAppStoreKey('repos', useShallow((rs) => {
    const ids = idsOf(rs).sort()
    return { ids }
  }))
  const bad4 = useAppStoreKey('repos', useShallow((rs) => rowsOf(rs).sort()))
  const bad5 = useAppStoreKey('repos', useShallow((rs) => [...rowsOf(rs)].sort()))
  const bad6 = useAppStore(useShallow(selectUncachedSibling))
  const bad7 = useAppStoreKey('agentStatusByPaneKey', useShallow((m) => [...m.entries()]))
  const bad8 = useAppStoreKey('agentStatusByPaneKey', (m) => Array.from(m.values()))
  const bad9 = useAppStoreKey('repos', useShallow((rs) => Array.from(rs, (r) => ({ id: r.id }))))
  const bad10 = useAppStoreKey('repos', useShallow((rs) => pinnedRows.concat(rowsOf(rs))))
  const bad11 = useAppStoreKey('repos', (rs) => pinnedRows.concat(rowsOf(rs)))
  const bad12 = useAppStoreKey('repos', useShallow((rs) => ({ rows: pinnedRows.concat(rowsOf(rs)) })))
  const bad13 = useAppStoreKey('agentStatusByPaneKey', useShallow((m) => [...m]))
  const bad14 = useAppStoreKey('agentStatusByPaneKey', useShallow((m) => Array.from(m)))
  const bad15 = useAppStoreKey('repos', (rs) => rs.slice(0, 5))
  const bad16 = useAppStoreKey('repos', useShallow((rs) => ({ recent: rs.slice(0, 5) })))
  const bad17 = useAppStore(useShallow(({ agentStatusByPaneKey }) => [...agentStatusByPaneKey]))
  const bad18 = useAppStore(useShallow((s) => {
    const { agentStatusByPaneKey: m } = s
    return Array.from(m)
  }))
  return [
    ok1, ok2, ok3, ok4, ok5, ok6, ok7, ok8,
    bad1, bad2, bad3, bad4, bad5, bad6, bad7, bad8, bad9, bad10, bad11, bad12, bad13, bad14,
    bad15, bad16, bad17, bad18
  ]
}
`
    )
    expect(r5Edge.map((d) => d.code).toSorted()).toEqual(
      [
        'app-store-performance(no-fresh-selector-result)',
        'app-store-performance(no-fresh-selector-result)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-fresh-selector-result)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-fresh-selector-result)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-fresh-selector-result)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(prefer-key-scoped-selector)',
        'app-store-performance(no-nested-fresh-under-shallow)'
      ].toSorted()
    )
  })
})
