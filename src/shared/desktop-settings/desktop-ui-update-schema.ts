import type { PersistedUIState } from '../orca-profiles/persisted-ui-state-types'
import { UiUpdateFields } from '../rpc-contract/client-ui/client-ui-params'
import { RETIRED_UI_UPDATE_KEYS } from '../rpc-contract/client-ui/ui-update-value-tolerance-params'
import * as G from '../validation/settings-object-guards'
import {
  DESKTOP_ONLY_WRITABLE_UI_CHECKS,
  MAIN_ONLY_READ_ONLY_UI_CHECKS,
  SHARED_UI_OVERRIDES,
  words,
  type SplitW,
  type UiCheck
} from './desktop-ui-field-checks'

type RpcOnlyUiKey = 'showWorkspaceLineage'
const RPC_ONLY_UI_KEYS: ReadonlySet<string> = new Set(['showWorkspaceLineage'])
type SharedRpcUiKey = Exclude<keyof typeof UiUpdateFields.shape, RpcOnlyUiKey>
export type DesktopOnlyWritableUiKey = keyof typeof DESKTOP_ONLY_WRITABLE_UI_CHECKS
export type DesktopWritableUiKey = SharedRpcUiKey | DesktopOnlyWritableUiKey
type MainOnlyReadOnlyUiKey = keyof typeof MAIN_ONLY_READ_ONLY_UI_CHECKS
type CoveredUiKey = DesktopWritableUiKey | MainOnlyReadOnlyUiKey

const _EXHAUSTIVE_UI_KEYS: [
  Exclude<keyof PersistedUIState, CoveredUiKey>,
  Exclude<CoveredUiKey, keyof PersistedUIState>,
  Extract<DesktopOnlyWritableUiKey, SharedRpcUiKey>,
  Extract<MainOnlyReadOnlyUiKey, DesktopWritableUiKey>
] extends [never, never, never, never]
  ? true
  : never = true
void _EXHAUSTIVE_UI_KEYS

type RequiredUiKey = {
  [K in keyof PersistedUIState]-?: undefined extends PersistedUIState[K] ? never : K
}[keyof PersistedUIState]
const exactKeySet = <Expected extends string, const S extends string>(
  s: [Exclude<Expected, SplitW<S>>, Exclude<SplitW<S>, Expected>] extends [never, never] ? S : never
): ReadonlySet<string> => new Set(words(s))
const REQUIRED_UI_KEYS = exactKeySet<
  RequiredUiKey,
  'lastActiveRepoId lastActiveWorktreeId activeView sidebarWidth rightSidebarOpen rightSidebarTab rightSidebarExplorerView rightSidebarWidth groupBy sortBy projectOrderBy showActiveOnly hideDefaultBranchWorkspace filterRepoIds collapsedGroups uiZoomLevel editorFontZoomLevel worktreeCardProperties statusBarItems statusBarVisible dismissedUpdateVersion lastUpdateCheckAt'
>(
  'lastActiveRepoId lastActiveWorktreeId activeView sidebarWidth rightSidebarOpen rightSidebarTab rightSidebarExplorerView rightSidebarWidth groupBy sortBy projectOrderBy showActiveOnly hideDefaultBranchWorkspace filterRepoIds collapsedGroups uiZoomLevel editorFontZoomLevel worktreeCardProperties statusBarItems statusBarVisible dismissedUpdateVersion lastUpdateCheckAt'
)

const ALL_UI_CHECKS: Partial<Record<string, UiCheck>> = {
  ...SHARED_UI_OVERRIDES,
  ...DESKTOP_ONLY_WRITABLE_UI_CHECKS,
  ...MAIN_ONLY_READ_ONLY_UI_CHECKS
}
const PRE_SCALARS = new Set(
  words(
    'rightSidebarTab setupGuideBrowserMilestoneMigrated setupGuideBrowserMilestoneLegacyComplete sortBy agentsReadFilter'
  )
)
export const PRE_NORMALIZED_UI_KEYS: ReadonlySet<string> = new Set([
  ...PRE_SCALARS,
  ...words(
    'explorerDisplayRootByWorktree gitGraphFiltersByWorktree showDotfilesByWorktree notificationsMutedByWorktree rightSidebarStateByWorktree workspaceStatuses'
  )
])

const isSharedRpcUiKey = (k: string): k is SharedRpcUiKey =>
  !RPC_ONLY_UI_KEYS.has(k) && Object.hasOwn(UiUpdateFields.shape, k)
const isDesktopWritableUiKey = (k: string): k is DesktopWritableUiKey =>
  isSharedRpcUiKey(k) || Object.hasOwn(DESKTOP_ONLY_WRITABLE_UI_CHECKS, k)
const isKnownUiKey = (k: string): boolean =>
  isDesktopWritableUiKey(k) || Object.hasOwn(MAIN_ONLY_READ_ONLY_UI_CHECKS, k)
const isZod = (x: unknown): x is { safeParse: (v: unknown) => { success: boolean } } =>
  typeof x === 'object' && x !== null && 'safeParse' in x && typeof x.safeParse === 'function'

const isValidUiStateValue = (
  k: string,
  v: unknown,
  mode: 'write' | 'read',
  cur?: unknown
): boolean => {
  const strict = mode === 'write'
  const fn = !strict || isDesktopWritableUiKey(k) ? G.ownValue(ALL_UI_CHECKS, k) : null
  if (fn !== null && fn !== undefined) {
    return fn(v, strict, cur)
  }
  const parser = fn === null || !isSharedRpcUiKey(k) ? null : Reflect.get(UiUpdateFields.shape, k)
  return G.noReservedDeep(v) && isZod(parser) && parser.safeParse(v).success
}

/** Validates a desktop ui:set payload before any chrome, sidecar, trust, or SQLite mutation. */
export function validateDesktopUiUpdate(
  input: unknown,
  cur?: Partial<PersistedUIState> | ((key: string) => unknown)
): Partial<PersistedUIState> {
  if (!G.isActualPlainObject(input)) {
    throw new Error('Invalid UI state update: expected a plain object')
  }
  const admitted: Record<string, unknown> = {}
  const invalid: string[] = []
  for (const [k, v] of Object.entries(input)) {
    if (RETIRED_UI_UPDATE_KEYS.has(k)) {
      continue
    }
    const st = typeof cur === 'function' ? cur(k) : G.ownValue(cur, k)
    if (
      !G.isReservedPrototypeKey(k) &&
      isDesktopWritableUiKey(k) &&
      (v === undefined ? !REQUIRED_UI_KEYS.has(k) : isValidUiStateValue(k, v, 'write', st))
    ) {
      admitted[k] = v === undefined ? v : (G.ownValue(ALL_UI_CHECKS, k)?.carry?.(v, st) ?? v)
    } else {
      invalid.push(k)
    }
  }
  if (invalid.length > 0) {
    throw new Error(`Invalid UI state update: ${invalid.join(', ')}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every own key/value passed its typed UI domain validator.
  return admitted as Partial<PersistedUIState>
}

export const hasDamagedPreNormalizedUiState = (raw: unknown): boolean =>
  G.isActualPlainObject(raw) &&
  Object.entries(raw).some(
    ([k, v]) => PRE_SCALARS.has(k) && v !== undefined && !isValidUiStateValue(k, v, 'read')
  )

/** Single-pass map salvage on load: visits healthy entries once without cloning or re-checking. */
export function salvageLoadedUiMap<
  K extends
    | 'explorerDisplayRootByWorktree'
    | 'gitGraphFiltersByWorktree'
    | 'showDotfilesByWorktree'
    | 'notificationsMutedByWorktree'
    | 'rightSidebarStateByWorktree'
>(key: K, raw: unknown, onRepair: () => void): NonNullable<PersistedUIState[K]> {
  const res = raw === undefined ? null : G.ownValue(ALL_UI_CHECKS, key)?.salvage?.(raw)
  if (res ? res.repaired : raw !== undefined) {
    onRepair()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: salvage returns a validated map for key.
  return (res ? res.value : {}) as NonNullable<PersistedUIState[K]>
}

/** Repairs invalid known UI fields per key while keeping valid siblings and ordinary future keys untouched. */
export function sanitizeLoadedUiState(
  loaded: PersistedUIState,
  defaults: PersistedUIState,
  skipKeys?: ReadonlySet<string>
): { ui: PersistedUIState; repaired: boolean } {
  let next: Record<string, unknown> | null = null
  const set = (k: string, val: unknown) => {
    next ??= { ...loaded }
    if (val === undefined) {
      delete next[k]
    } else {
      next[k] = val
    }
  }
  for (const [k, v] of Object.entries(loaded)) {
    if (skipKeys?.has(k)) {
      continue
    }
    const drop =
      G.isReservedPrototypeKey(k) ||
      RETIRED_UI_UPDATE_KEYS.has(k) ||
      k === 'featureInteractionTelemetryBuckets'
    if (!drop && !isKnownUiKey(k)) {
      const cleaned = G.stripReservedDeep(v)
      if (cleaned !== v) {
        set(k, cleaned === G.DROP_RESERVED ? undefined : cleaned)
      }
      continue
    }
    if (!drop && (v === undefined ? !REQUIRED_UI_KEYS.has(k) : isValidUiStateValue(k, v, 'read'))) {
      continue
    }
    const salv = !drop && v !== undefined ? G.ownValue(ALL_UI_CHECKS, k)?.salvage?.(v) : null
    set(k, salv ? salv.value : drop ? undefined : G.ownValue(defaults, k))
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: next is a shallow repair of PersistedUIState.
  return { ui: (next ?? loaded) as PersistedUIState, repaired: next !== null }
}
