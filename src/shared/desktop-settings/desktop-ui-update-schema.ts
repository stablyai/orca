import type { PersistedUIState } from '../orca-profiles/persisted-ui-state-types'
import { UiUpdateFields } from '../rpc-contract/client-ui/client-ui-params'
import { RETIRED_UI_UPDATE_KEYS } from '../rpc-contract/client-ui/ui-update-value-tolerance-params'
import * as G from '../validation/settings-object-guards'
import {
  DESKTOP_ONLY_WRITABLE_UI_CHECKS,
  isZodParser,
  MAIN_ONLY_READ_ONLY_UI_CHECKS,
  SHARED_UI_OVERRIDES,
  words,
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

type SplitW<S extends string, A extends string = never> = S extends `${infer H} ${infer T}`
  ? SplitW<T, A | H>
  : A | S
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
const PRE_NORMALIZED_UI_KEYS: ReadonlySet<string> = new Set(
  words(
    'rightSidebarTab setupGuideBrowserMilestoneMigrated setupGuideBrowserMilestoneLegacyComplete sortBy agentsReadFilter explorerDisplayRootByWorktree gitGraphFiltersByWorktree showDotfilesByWorktree notificationsMutedByWorktree workspaceStatuses'
  )
)

const isSharedRpcUiKey = (k: string): k is SharedRpcUiKey =>
  !RPC_ONLY_UI_KEYS.has(k) && Object.hasOwn(UiUpdateFields.shape, k)
const isDesktopWritableUiKey = (k: string): k is DesktopWritableUiKey =>
  isSharedRpcUiKey(k) || Object.hasOwn(DESKTOP_ONLY_WRITABLE_UI_CHECKS, k)
const isKnownUiKey = (k: string): boolean =>
  isDesktopWritableUiKey(k) || Object.hasOwn(MAIN_ONLY_READ_ONLY_UI_CHECKS, k)

function isValidUiStateValue(
  k: string,
  v: unknown,
  mode: 'write' | 'read',
  cur?: unknown
): boolean {
  const strict = mode === 'write'
  if (strict && !isDesktopWritableUiKey(k)) {
    return false
  }
  const fn = G.ownValue(ALL_UI_CHECKS, k)
  if (fn) {
    return fn(v, strict, cur)
  }
  if (isSharedRpcUiKey(k)) {
    const parser = Reflect.get(UiUpdateFields.shape, k)
    return G.noReservedDeep(v) && isZodParser(parser) && parser.safeParse(v).success
  }
  return false
}

/** Validates a desktop ui:set payload before any chrome, sidecar, trust, or SQLite mutation. */
export function validateDesktopUiUpdate(
  input: unknown,
  cur?: Partial<PersistedUIState>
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
    if (G.isReservedPrototypeKey(k) || !isDesktopWritableUiKey(k)) {
      invalid.push(k)
      continue
    }
    const st = cur && Object.hasOwn(cur, k) ? Reflect.get(cur, k) : undefined
    if (v === undefined ? !REQUIRED_UI_KEYS.has(k) : isValidUiStateValue(k, v, 'write', st)) {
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
    ([k, v]) =>
      PRE_NORMALIZED_UI_KEYS.has(k) && v !== undefined && !isValidUiStateValue(k, v, 'read')
  )

/** Repairs invalid known UI fields per key while keeping valid siblings and ordinary future keys untouched. */
export function sanitizeLoadedUiState(
  loaded: PersistedUIState,
  defaults: PersistedUIState
): { ui: PersistedUIState; repaired: boolean } {
  let next: Record<string, unknown> | null = null
  for (const [k, v] of Object.entries(loaded)) {
    const drop =
      G.isReservedPrototypeKey(k) ||
      RETIRED_UI_UPDATE_KEYS.has(k) ||
      k === 'featureInteractionTelemetryBuckets'
    const known = !drop && isKnownUiKey(k)
    const fb: unknown = Object.hasOwn(defaults, k) ? Reflect.get(defaults, k) : undefined
    if (
      !drop &&
      (!known || (v === undefined ? !REQUIRED_UI_KEYS.has(k) : isValidUiStateValue(k, v, 'read')))
    ) {
      continue
    }
    const salv = !drop && v !== undefined ? G.ownValue(ALL_UI_CHECKS, k)?.salvage?.(v) : null
    const rep = salv ? salv.value : drop ? undefined : fb
    next ??= { ...loaded }
    if (rep === undefined) {
      delete next[k]
    } else {
      next[k] = rep
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: next is a shallow repair of PersistedUIState.
  return { ui: (next ?? loaded) as PersistedUIState, repaired: next !== null }
}
