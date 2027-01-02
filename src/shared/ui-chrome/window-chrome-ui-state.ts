import { DEFAULT_BOT_SIDEBAR_VIEW } from '../bots/sidebar/bot-sidebar-view'
import { persistedUIValuesEqual } from '../collections/persisted-ui-equality'
import { isPluginPageArrangementId } from '../plugins/frames/plugin-tab-key'
import type { PersistedUIState } from '../orca-profiles/persisted-ui-state-types'
import { DEFAULT_HIDE_SLEEPING_WORKSPACES } from '../workspace-view/sleeping-workspace-visibility'
import { parseWindowChromeUIState } from './window-chrome-ui-state-parse'

export {
  MAX_LEFT_SIDEBAR_WIDTH,
  MAX_RIGHT_SIDEBAR_WIDTH,
  clampSidebarWidth,
  parseRightSidebarExplorerView,
  parseRightSidebarTab,
  parseWindowChromeUIState
} from './window-chrome-ui-state-parse'

/** Window-frame chrome keys inherited from the source window when popping out. */
const WINDOW_CHROME_LAYOUT_KEYS = [
  'rightSidebarOpen',
  'rightSidebarWidth',
  'rightSidebarWidthByPanel',
  'rightSidebarTab',
  'rightSidebarExplorerView',
  'activityBarPosition',
  'sidebarOpen',
  'sidebarWidth',
  'statusBarVisible',
  'uiZoomLevel',
  'editorFontZoomLevel',
  'nativeChatFontSize',
  'markdownTocPanelWidth',
  'combinedDiffFileTreeWidth'
] as const satisfies readonly (keyof PersistedUIState)[]

/** Per-window sidebar sort, group, hide filter, and fold keys (seeded from main when a window opens). */
const WINDOW_SIDEBAR_VIEW_KEYS = [
  'groupBy',
  'sortBy',
  'projectOrderBy',
  'hideSleepingWorkspaces',
  'alwaysShowDefaultBranchWorkspace',
  'hideDefaultBranchWorkspace',
  'hideAutomationGeneratedWorkspaces',
  'hideCliCreatedWorkspaces',
  'hideDetachedHeadWorkspaces',
  'hideWorkspacesFromOtherDevices',
  'hideBotCreatedWorkspaces',
  'botSidebarView',
  'botsVisibleHostIds',
  'botChatFolds',
  'collapsedGroups'
] as const satisfies readonly (keyof PersistedUIState)[]

/** PersistedUIState keys owned per window rather than shared across open windows. */
const PER_WINDOW_UI_KEYS = [
  ...WINDOW_CHROME_LAYOUT_KEYS,
  ...WINDOW_SIDEBAR_VIEW_KEYS
] as const satisfies readonly (keyof PersistedUIState)[]

type WindowChromeLayoutKey = (typeof WINDOW_CHROME_LAYOUT_KEYS)[number]
type PerWindowUIKey = (typeof PER_WINDOW_UI_KEYS)[number]

/** Per-window chrome and sidebar-view overrides persisted with a secondary window's restore record. */
export type WindowChromeUIState = Partial<Pick<PersistedUIState, PerWindowUIKey>>

const PER_WINDOW_UI_KEY_SET: ReadonlySet<string> = new Set(PER_WINDOW_UI_KEYS)

function isPerWindowUIKey(key: string): key is PerWindowUIKey {
  return PER_WINDOW_UI_KEY_SET.has(key)
}

/** Extract sanitized per-window chrome fields from a full or partial PersistedUIState (sparse). */
function pickWindowChromeUIState(ui: Partial<PersistedUIState>): WindowChromeUIState {
  return parseWindowChromeUIState(ui) ?? {}
}

/** Materialize a complete per-window snapshot from main's full PersistedUIState so absent optional filter flags
 * in main cannot later leak into a secondary window when main toggles them. */
export function snapshotWindowChromeUIState(ui: PersistedUIState): WindowChromeUIState {
  const picked = parseWindowChromeUIState(ui) ?? {}
  return {
    ...picked,
    // A secondary window with no saved panel widths must mask later resizes from the main window.
    rightSidebarWidthByPanel: picked.rightSidebarWidthByPanel ?? {},
    groupBy: picked.groupBy ?? 'repo',
    sortBy: picked.sortBy ?? 'smart',
    projectOrderBy: picked.projectOrderBy ?? 'manual',
    hideSleepingWorkspaces: picked.hideSleepingWorkspaces ?? DEFAULT_HIDE_SLEEPING_WORKSPACES,
    alwaysShowDefaultBranchWorkspace: picked.alwaysShowDefaultBranchWorkspace ?? true,
    hideDefaultBranchWorkspace: picked.hideDefaultBranchWorkspace ?? false,
    hideAutomationGeneratedWorkspaces: picked.hideAutomationGeneratedWorkspaces ?? false,
    hideCliCreatedWorkspaces: picked.hideCliCreatedWorkspaces ?? false,
    hideDetachedHeadWorkspaces: picked.hideDetachedHeadWorkspaces ?? false,
    hideWorkspacesFromOtherDevices: picked.hideWorkspacesFromOtherDevices ?? false,
    hideBotCreatedWorkspaces: picked.hideBotCreatedWorkspaces ?? true,
    botSidebarView: picked.botSidebarView
      ? { ...picked.botSidebarView }
      : { ...DEFAULT_BOT_SIDEBAR_VIEW },
    botsVisibleHostIds: picked.botsVisibleHostIds ?? null,
    // Newly seeded secondary windows start unfolded so a collapsed section in main never hides their sidebar;
    // moved bots carry over their own row and chat fold entries on open/transfer.
    collapsedGroups: [],
    botChatFolds: {}
  }
}

/** Extract only window-frame layout chrome keys (excluding sidebar sort/group/filter state). */
export function pickWindowChromeLayoutUIState(
  ui: Partial<PersistedUIState> | undefined
): Partial<Pick<PersistedUIState, WindowChromeLayoutKey>> {
  if (!ui) {
    return {}
  }
  const parsed = parseWindowChromeUIState(ui)
  if (!parsed) {
    return {}
  }
  const out: Partial<Pick<PersistedUIState, WindowChromeLayoutKey>> = {}
  if (parsed.rightSidebarOpen !== undefined) {
    out.rightSidebarOpen = parsed.rightSidebarOpen
  }
  if (parsed.rightSidebarWidth !== undefined) {
    out.rightSidebarWidth = parsed.rightSidebarWidth
  }
  if (parsed.rightSidebarWidthByPanel !== undefined) {
    out.rightSidebarWidthByPanel = parsed.rightSidebarWidthByPanel
  }
  if (parsed.rightSidebarTab !== undefined) {
    out.rightSidebarTab = parsed.rightSidebarTab
  }
  if (parsed.rightSidebarExplorerView !== undefined) {
    out.rightSidebarExplorerView = parsed.rightSidebarExplorerView
  }
  if (parsed.activityBarPosition !== undefined) {
    out.activityBarPosition = parsed.activityBarPosition
  }
  if (parsed.sidebarOpen !== undefined) {
    out.sidebarOpen = parsed.sidebarOpen
  }
  if (parsed.sidebarWidth !== undefined) {
    out.sidebarWidth = parsed.sidebarWidth
  }
  if (parsed.statusBarVisible !== undefined) {
    out.statusBarVisible = parsed.statusBarVisible
  }
  if (parsed.uiZoomLevel !== undefined) {
    out.uiZoomLevel = parsed.uiZoomLevel
  }
  if (parsed.editorFontZoomLevel !== undefined) {
    out.editorFontZoomLevel = parsed.editorFontZoomLevel
  }
  if (parsed.nativeChatFontSize !== undefined) {
    out.nativeChatFontSize = parsed.nativeChatFontSize
  }
  if (parsed.markdownTocPanelWidth !== undefined) {
    out.markdownTocPanelWidth = parsed.markdownTocPanelWidth
  }
  if (parsed.combinedDiffFileTreeWidth !== undefined) {
    out.combinedDiffFileTreeWidth = parsed.combinedDiffFileTreeWidth
  }
  return out
}

/** Merge a sanitized per-window patch onto an existing per-window chrome record without mutating either input. */
export function mergeWindowChromeUIState(
  base: WindowChromeUIState | undefined,
  patch: Partial<PersistedUIState>
): WindowChromeUIState {
  const sanitizedPatch = parseWindowChromeUIState(patch)
  if (!sanitizedPatch) {
    return base ? cloneWindowChromeUIState(base) : {}
  }
  return {
    ...(base ? cloneWindowChromeUIState(base) : {}),
    ...sanitizedPatch
  }
}

export function cloneWindowChromeUIState(state: WindowChromeUIState): WindowChromeUIState {
  const out: WindowChromeUIState = { ...state }
  if (state.rightSidebarWidthByPanel) {
    out.rightSidebarWidthByPanel = { ...state.rightSidebarWidthByPanel }
  }
  if (state.botSidebarView) {
    out.botSidebarView = { ...state.botSidebarView }
  }
  if (Array.isArray(state.botsVisibleHostIds)) {
    out.botsVisibleHostIds = [...state.botsVisibleHostIds]
  }
  if (Array.isArray(state.collapsedGroups)) {
    out.collapsedGroups = [...state.collapsedGroups]
  }
  if (state.botChatFolds) {
    out.botChatFolds = { ...state.botChatFolds }
  }
  return out
}

/** Split a secondary window's `ui:set` patch into per-window chrome updates vs shared app-wide updates. */
export function partitionSecondaryUIUpdates(updates: Partial<PersistedUIState>): {
  readonly perWindow: WindowChromeUIState
  readonly shared: Partial<PersistedUIState>
} {
  const perWindow = pickWindowChromeUIState(updates)
  const shared: Partial<PersistedUIState> = { ...updates }
  delete shared.activeView
  for (const key of PER_WINDOW_UI_KEYS) {
    delete shared[key]
  }
  return { perWindow, shared }
}

/** Build the effective PersistedUIState snapshot delivered to a secondary window. */
export function overlayWindowChromeUIState(
  shared: PersistedUIState,
  windowUI: WindowChromeUIState | undefined
): PersistedUIState {
  return {
    ...shared,
    ...(windowUI ? cloneWindowChromeUIState(windowUI) : {}),
    activeView: 'terminal'
  }
}

/**
 * Only the main window arranges plugin pages, and it saves them without a broadcast. Every comparison against a
 * last-sent snapshot must go through this, or a later per-window write resends everything to every window.
 */
export function withoutPluginPageIds<T extends Partial<PersistedUIState>>(ui: T): T {
  const others = (ids: string[] = []): string[] =>
    ids.filter((id) => !isPluginPageArrangementId(id))
  return {
    ...ui,
    activityBarOrder: others(ui.activityBarOrder),
    activityBarHidden: others(ui.activityBarHidden)
  }
}

type SharedActivityLists = Pick<Partial<PersistedUIState>, 'activityBarOrder' | 'activityBarHidden'>

/** The lists in `incoming` with `own`'s plugin page ids: another window's copy can predate the last page change. */
export function keepOwnPluginPages(
  incoming: SharedActivityLists,
  own: SharedActivityLists
): SharedActivityLists {
  const merge = (theirs: string[], ours: string[] = []): string[] => {
    const merged = [
      ...theirs.filter((id) => !isPluginPageArrangementId(id)),
      ...ours.filter(isPluginPageArrangementId)
    ]
    return persistedUIValuesEqual(merged, ours) ? ours : merged
  }
  const { activityBarOrder, activityBarHidden } = incoming
  return {
    ...(activityBarOrder && { activityBarOrder: merge(activityBarOrder, own.activityBarOrder) }),
    ...(activityBarHidden && {
      activityBarHidden: merge(activityBarHidden, own.activityBarHidden)
    })
  }
}

/** True when `updates` only moves, hides or shows plugin pages. */
export function onlyArrangesPluginPages(
  previous: Partial<PersistedUIState>,
  updates: Partial<PersistedUIState>
): boolean {
  const keys = Object.keys(updates)
  return (
    keys.length > 0 &&
    keys.every((key) => key === 'activityBarOrder' || key === 'activityBarHidden') &&
    persistedUIValuesEqual(
      withoutPluginPageIds(previous),
      withoutPluginPageIds({ ...previous, ...updates })
    )
  )
}

/** True when any shared (non-per-window, non-activeView) field differs between two PersistedUIState snapshots. */
export function hasSharedPersistedUIChange(
  previous: PersistedUIState,
  next: PersistedUIState
): boolean {
  const prevEntries = new Map<string, unknown>(Object.entries(withoutPluginPageIds(previous)))
  const nextEntries = new Map<string, unknown>(Object.entries(withoutPluginPageIds(next)))
  const keys = new Set<string>([...prevEntries.keys(), ...nextEntries.keys()])
  for (const key of keys) {
    if (key === 'activeView' || isPerWindowUIKey(key)) {
      continue
    }
    if (!persistedUIValuesEqual(prevEntries.get(key), nextEntries.get(key))) {
      return true
    }
  }
  return false
}
