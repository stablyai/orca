import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const ROOT = process.cwd()
const OXLINT_BIN = path.join(ROOT, 'node_modules/oxlint/bin/oxlint')
const PLUGIN_SPECIFIER = path.join(ROOT, 'config/oxlint-plugins/app-store-performance.mjs')

const tempRoot = mkdtempSync(path.join(tmpdir(), 'orca-app-store-lint-'))
const configPath = path.join(tempRoot, 'oxlint.json')
writeFileSync(
  configPath,
  JSON.stringify({
    plugins: [],
    categories: {
      correctness: 'off',
      suspicious: 'off',
      pedantic: 'off',
      perf: 'off',
      style: 'off',
      restriction: 'off',
      nursery: 'off'
    },
    jsPlugins: [{ name: 'app-store-performance', specifier: PLUGIN_SPECIFIER }],
    rules: {
      'app-store-performance/no-fresh-selector-result': 'error',
      'app-store-performance/no-nested-fresh-under-shallow': 'error',
      'app-store-performance/no-whole-hot-map-selector': 'error',
      'app-store-performance/no-action-selector': 'error',
      'app-store-performance/no-full-state-spread-in-set': 'error',
      'app-store-performance/prefer-key-scoped-selector': 'error'
    }
  })
)

function lintSnippet(relPath, code) {
  const fullPath = path.join(tempRoot, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, code)
  let stdout = ''
  try {
    stdout = execFileSync(
      process.execPath,
      [OXLINT_BIN, '--config', configPath, '--format', 'json', fullPath],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    )
  } catch (err) {
    stdout = String(err.stdout ?? '')
  }
  const parsed = JSON.parse(stdout)
  return (parsed.diagnostics ?? []).map((d) => ({
    code: d.code,
    message: d.message
  }))
}

describe('app-store-performance oxlint rules', () => {
  afterAll(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('catches action keys, fresh allocations, nested shallow allocations, and whole hot maps on useAppStoreKey* hooks', () => {
    const diagnostics = lintSnippet(
      'src/renderer/src/components/bad-key-hooks.tsx',
      `
import { shallow, useShallow } from '@/store/shallow'
import {
  useAppStoreKey,
  useAppStoreKeyWhen,
  useAppStoreKeys2,
  useAppStoreKeys2When,
  useAppStoreKeys3When
} from '@/store/use-app-store-keys'

export function Bad({ enabled }: { enabled: boolean }) {
  const a = useAppStoreKey('openModal')
  const b = useAppStoreKeyWhen(enabled, 'setActiveWorktree', (fn) => fn, null)
  const c = useAppStoreKeys2('settings', 'closeModal', (s, fn) => [s, fn], shallow)
  const d = useAppStoreKeys3When(enabled, 'settings', 'activeModal', 'openModal', (s) => s, null)
  const e = useAppStoreKey('repos', (repos) => repos.map((r) => r.id))
  const f = useAppStoreKeys2('settings', 'activeModal', (s, m) => ({ s, m }))
  const g = useAppStoreKeys2When(
    enabled,
    'settings',
    'activeModal',
    (s, m) => ({ nested: [s, m] }),
    null,
    shallow
  )
  const h = useAppStoreKey('tabsByWorktree')
  const i = useAppStoreKey('tabsByWorktree', (map) => map)
  const j = useAppStoreKeys2('tabsByWorktree', 'settings', (map) => map)
  const k = useAppStoreKey('repos', useShallow((repos) => ({ ids: repos.map((r) => r.id) })))
  return [a, b, c, d, e, f, g, h, i, j, k]
}
`
    )
    const codes = diagnostics.map((d) => d.code)
    expect(codes.filter((c) => c === 'app-store-performance(no-action-selector)')).toHaveLength(4)
    expect(
      codes.filter((c) => c === 'app-store-performance(no-fresh-selector-result)')
    ).toHaveLength(2)
    expect(
      codes.filter((c) => c === 'app-store-performance(no-nested-fresh-under-shallow)')
    ).toHaveLength(2)
    expect(
      codes.filter((c) => c === 'app-store-performance(no-whole-hot-map-selector)')
    ).toHaveLength(3)
  })

  it('allows valid useAppStoreKey* usage with shallow equality, derived hot-map reads, and custom comparators', () => {
    const diagnostics = lintSnippet(
      'src/renderer/src/components/good-key-hooks.tsx',
      `
import { shallow, useShallow } from '@/store/shallow'
import { useAppStoreKey, useAppStoreKeys2, useAppStoreKeys3When } from '@/store/use-app-store-keys'

const customEq = (a: unknown, b: unknown) => a === b

export function Good({ id, enabled }: { id: string; enabled: boolean }) {
  const a = useAppStoreKey('settings')
  const b = useAppStoreKey('tabsByWorktree', (map) => map[id]?.length ?? 0)
  const c = useAppStoreKey('repos', useShallow((repos) => repos.map((r) => r.id)))
  const d = useAppStoreKeys2('settings', 'activeModal', (s, m) => ({ s, m }), shallow)
  const e = useAppStoreKeys3When(enabled, 'settings', 'activeModal', 'sortEpoch', (s, m, n) => ({ s, m, n }), null, customEq)
  return [a, b, c, d, e]
}
`
    )
    expect(diagnostics).toEqual([])
  })

  it('catches full-state spreads in useAppStore.setState and slice set(), while allowing replace=true and React useState', () => {
    const storeBad = lintSnippet(
      'src/renderer/src/store/slices/bad-spread.ts',
      `
import { useAppStore } from '@/store'

export function createSlice(set: any, get: any) {
  return {
    a: () => set((s: any) => ({ ...s, sortEpoch: 1 })),
    b: () => set({ ...get(), sortEpoch: 2 }),
    c: () => useAppStore.setState((s) => ({ ...s, sortEpoch: 3 })),
    d: () => useAppStore.setState({ ...useAppStore.getState(), sortEpoch: 4 })
  }
}
`
    )
    expect(storeBad.map((d) => d.code)).toEqual([
      'app-store-performance(no-full-state-spread-in-set)',
      'app-store-performance(no-full-state-spread-in-set)',
      'app-store-performance(no-full-state-spread-in-set)',
      'app-store-performance(no-full-state-spread-in-set)'
    ])

    const storeGood = lintSnippet(
      'src/renderer/src/store/slices/good-spread.ts',
      `
import { useState } from 'react'
import { useAppStore } from '@/store'

export function createSlice(set: any, get: any) {
  return {
    a: () => set((s: any) => ({ sortEpoch: s.sortEpoch + 1 })),
    b: () => set({ sortEpoch: get().sortEpoch + 1 }),
    c: () => useAppStore.setState((s) => ({ ...s, sortEpoch: 1 }), true)
  }
}

export function useLocal() {
  const [, setState] = useState({ a: 1 })
  return () => setState((prev) => ({ ...prev, a: 2 }))
}
`
    )
    expect(storeGood).toEqual([])
  })

  it('flags trivial 1-to-3-key useAppStore selectors via prefer-key-scoped-selector without flagging helper/layout/multi-key selectors', () => {
    const diagnostics = lintSnippet(
      'src/renderer/src/components/sidebar/workspace-card/sample-card.tsx',
      `
import { useAppStore } from '@/store'
import { useShallow } from '@/store/shallow'

function selectMany(state: any) {
  return state.a + state.b + state.c + state.d
}

export function Card({ id }: { id: string }) {
  const flagged1 = useAppStore((s) => s.settings)
  const flagged2 = useAppStore((s) => s.notificationsMutedByWorktree?.[id] === true)
  const flagged3 = useAppStore(useShallow((s) => ({ a: s.settings, b: s.activeModal })))
  const flagged4 = useAppStore(({ settings, activeModal }) => Boolean(settings && activeModal))

  const okHelper = useAppStore(selectMany)
  const okEscaped = useAppStore((s) => selectMany(s))
  const okFourKeys = useAppStore((s) => s.a + s.b + s.c + s.d)
  const okLayoutField = useAppStore((s) => s.tabsByWorktree[id]?.length ?? 0)
  return [flagged1, flagged2, flagged3, flagged4, okHelper, okEscaped, okFourKeys, okLayoutField]
}
`
    )
    expect(diagnostics.map((d) => d.code)).toEqual([
      'app-store-performance(prefer-key-scoped-selector)',
      'app-store-performance(prefer-key-scoped-selector)',
      'app-store-performance(prefer-key-scoped-selector)',
      'app-store-performance(prefer-key-scoped-selector)'
    ])
  })

  it('handles casts, optional chaining, conditional/map nested shallow, default params, renderer-root imports, destructured slices, and React dispatchers', () => {
    // 1) Casts, optional chaining, nested shallow in conditional & .map, default param on hot map, renderer-root relative import
    const rootBad = lintSnippet(
      'src/renderer/src/App.tsx',
      `
import { shallow } from './store/shallow'
import { useAppStoreKey, useAppStoreKeys2 } from './store/use-app-store-keys'

export function Root({ enabled }: { enabled: boolean }) {
  const a = useAppStoreKeys2('settings', 'activeModal', (s, m) => [s, m] as const)
  const b = useAppStoreKey('repos', (r) => r?.map((x) => x.id))
  const c = useAppStoreKeys2('repos', 'settings', (repos, s) => (s ? { ids: repos.map((r) => r.id) } : null), shallow)
  const d = useAppStoreKeys2('repos', 'settings', (repos) => repos.map((r) => ({ id: r.id })), shallow)
  const d2 = useAppStoreKeys2('repos', 'settings', (repos) => repos.flatMap((r) => [{ id: r.id }]), shallow)
  const e = useAppStoreKey('tabsByWorktree', (map = {}) => map)
  const f = useAppStoreKey('openModal')
  return [a, b, c, d, d2, e, f]
}
`
    )
    expect(rootBad.map((d) => d.code).toSorted()).toEqual(
      [
        'app-store-performance(no-fresh-selector-result)',
        'app-store-performance(no-fresh-selector-result)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-nested-fresh-under-shallow)',
        'app-store-performance(no-whole-hot-map-selector)',
        'app-store-performance(no-action-selector)'
      ].toSorted()
    )

    // 2) Valid derived hot-map selector wrapped in useCallback / imported helper must NOT false-positive
    const derivedOk = lintSnippet(
      'src/renderer/src/components/derived-hot-map.tsx',
      `
import { useCallback } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectCount } from './helpers'

export function Derived({ id }: { id: string }) {
  const a = useAppStoreKey('tabsByWorktree', useCallback((map) => map[id]?.length ?? 0, [id]))
  const b = useAppStoreKey('tabsByWorktree', selectCount)
  const c = useAppStoreKey('repos', useShallow((repos) => repos.flatMap((r) => (r.id ? [r.id] : []))))
  return [a, b, c]
}
`
    )
    expect(derivedOk).toEqual([])

    // 3) Destructured { set, get } + default param (s = get()) flagged; destructured const { settings } = get() & React Dispatch allowed
    const spreadEdge = lintSnippet(
      'src/renderer/src/store/slices/edge-spread.ts',
      `
import type { Dispatch, SetStateAction } from 'react'

export function teardown(args: { set: any; get: any }) {
  const { set, get } = args
  set((s: any) => ({ ...s, sortEpoch: 1 }))
  set((s = get()) => ({ ...s, sortEpoch: 2 }))
  const { settings } = get()
  set({ settings: { ...settings, theme: 'dark' } })
}

export function reactHelper(setState: Dispatch<SetStateAction<{ flag: boolean }>>) {
  setState((prev) => ({ ...prev, flag: true }))
}
`
    )
    expect(spreadEdge.map((d) => d.code)).toEqual([
      'app-store-performance(no-full-state-spread-in-set)',
      'app-store-performance(no-full-state-spread-in-set)'
    ])
  })

  it('guards against recursive flatMap cycles, non-array flatMap objects, chained/Object.entries/aliased allocations, useCallback/casts, conditional equality, key aliases, SliceSet/captured snapshots, and destructured React dispatchers', () => {
    // 1) Recursive flatMap does not stack-overflow; mixed action+state selector is not narrowed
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

    // 2) All Codex R2 bypasses are caught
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

    // 3) JiraSliceSet and captured snapshot from enclosing scope are caught; destructured React Dispatch in store/ is allowed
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

  it('catches uncached branches in memoized selectors, local const helper calls, StoreApi.getState spreads, aliased useCallback, and flatMap(Object.entries) while allowing (enabled && sameIds) || shallow', () => {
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

export function R5Edge() {
  const ok1 = useAppStore(selectCachedHelperObj)
  const ok2 = useAppStore(selectCachedHelperMap)
  const bad1 = useAppStore(selectConditionallyCached)
  const bad2 = useAppStoreKey('repos', useShallow((rs) => {
    const ids = idsOf(rs).sort()
    return { ids }
  }))
  return [ok1, ok2, bad1, bad2]
}
`
    )
    expect(r5Edge.map((d) => d.code).toSorted()).toEqual(
      [
        'app-store-performance(no-fresh-selector-result)',
        'app-store-performance(no-nested-fresh-under-shallow)'
      ].toSorted()
    )
  })
})
