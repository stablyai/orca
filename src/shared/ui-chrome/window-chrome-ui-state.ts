import { persistedUIValuesEqual } from '../collections/persisted-ui-equality'
import { clampMarkdownTocPanelWidth } from '../editor/markdown/markdown-toc-panel-width'
import type { PersistedUIState } from '../orca-profiles/persisted-ui-state-types'
import { isPluginPanelTabKey } from '../plugins/frames/plugin-tab-key'
import { clampCombinedDiffFileTreeWidth } from '../source-control/diff/combined-diff-file-tree-width'
import { STATIC_RIGHT_SIDEBAR_TABS, type RightSidebarTab } from './ui-chrome-types'

const MIN_SIDEBAR_WIDTH = 220
const MAX_LEFT_SIDEBAR_WIDTH = 500
const MAX_RIGHT_SIDEBAR_WIDTH = 4000

/** PersistedUIState keys owned per window rather than shared across open windows. */
export const PER_WINDOW_UI_KEYS = [
  'rightSidebarOpen',
  'rightSidebarWidth',
  'rightSidebarTab',
  'rightSidebarExplorerView',
  'activityBarPosition',
  'sidebarOpen',
  'sidebarWidth',
  'statusBarVisible',
  'markdownTocPanelWidth',
  'combinedDiffFileTreeWidth',
  'groupBy',
  'sortBy',
  'collapsedGroups',
  'hideSleepingWorkspaces',
  'alwaysShowDefaultBranchWorkspace',
  'hideDefaultBranchWorkspace',
  'hideAutomationGeneratedWorkspaces',
  'hideCliCreatedWorkspaces',
  'hideDetachedHeadWorkspaces',
  'hideWorkspacesFromOtherDevices'
] as const satisfies readonly (keyof PersistedUIState)[]

export type PerWindowUIKey = (typeof PER_WINDOW_UI_KEYS)[number]

/** Per-window chrome and sidebar-view overrides persisted with a secondary window's restore record. */
export type WindowChromeUIState = Partial<Pick<PersistedUIState, PerWindowUIKey>>

const PER_WINDOW_UI_KEY_SET: ReadonlySet<string> = new Set(PER_WINDOW_UI_KEYS)

export function isPerWindowUIKey(key: string): key is PerWindowUIKey {
  return PER_WINDOW_UI_KEY_SET.has(key)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function clampWidth(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined
  }
  return Math.min(max, Math.max(min, value))
}

function parseRightSidebarTab(value: unknown): RightSidebarTab | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const staticTab = STATIC_RIGHT_SIDEBAR_TABS.find((tab) => tab === value)
  if (staticTab !== undefined) {
    return staticTab
  }
  return isPluginPanelTabKey(value) ? value : undefined
}

function parseGroupBy(value: unknown): PersistedUIState['groupBy'] | undefined {
  if (value === 'flat') {
    return 'none'
  }
  if (
    value === 'none' ||
    value === 'workspace-status' ||
    value === 'repo' ||
    value === 'pr-status'
  ) {
    return value
  }
  return undefined
}

function parseSortBy(value: unknown): PersistedUIState['sortBy'] | undefined {
  if (
    value === 'name' ||
    value === 'smart' ||
    value === 'recent' ||
    value === 'repo' ||
    value === 'manual'
  ) {
    return value
  }
  return undefined
}

function parseCollapsedGroups(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const unique = new Set<string>()
  for (const item of value) {
    if (typeof item === 'string') {
      unique.add(item)
    }
  }
  return [...unique]
}

/** Parse and sanitize a persisted or IPC-supplied per-window UI chrome record; returns undefined when empty or invalid. */
export function parseWindowChromeUIState(raw: unknown): WindowChromeUIState | undefined {
  if (!isPlainRecord(raw)) {
    return undefined
  }
  const out: WindowChromeUIState = {}
  if (typeof raw.rightSidebarOpen === 'boolean') {
    out.rightSidebarOpen = raw.rightSidebarOpen
  }
  const rightSidebarWidth = clampWidth(
    raw.rightSidebarWidth,
    MIN_SIDEBAR_WIDTH,
    MAX_RIGHT_SIDEBAR_WIDTH
  )
  if (rightSidebarWidth !== undefined) {
    out.rightSidebarWidth = rightSidebarWidth
  }
  const rightSidebarTab = parseRightSidebarTab(raw.rightSidebarTab)
  if (rightSidebarTab !== undefined) {
    out.rightSidebarTab = rightSidebarTab
  }
  if (raw.rightSidebarExplorerView === 'files' || raw.rightSidebarExplorerView === 'search') {
    out.rightSidebarExplorerView = raw.rightSidebarExplorerView
  } else if (rightSidebarTab === 'search') {
    out.rightSidebarExplorerView = 'search'
  }
  if (raw.activityBarPosition === 'top' || raw.activityBarPosition === 'side') {
    out.activityBarPosition = raw.activityBarPosition
  }
  if (typeof raw.sidebarOpen === 'boolean') {
    out.sidebarOpen = raw.sidebarOpen
  }
  const sidebarWidth = clampWidth(raw.sidebarWidth, MIN_SIDEBAR_WIDTH, MAX_LEFT_SIDEBAR_WIDTH)
  if (sidebarWidth !== undefined) {
    out.sidebarWidth = sidebarWidth
  }
  if (typeof raw.statusBarVisible === 'boolean') {
    out.statusBarVisible = raw.statusBarVisible
  }
  if (typeof raw.markdownTocPanelWidth === 'number' && Number.isFinite(raw.markdownTocPanelWidth)) {
    out.markdownTocPanelWidth = clampMarkdownTocPanelWidth(raw.markdownTocPanelWidth)
  }
  if (
    typeof raw.combinedDiffFileTreeWidth === 'number' &&
    Number.isFinite(raw.combinedDiffFileTreeWidth)
  ) {
    out.combinedDiffFileTreeWidth = clampCombinedDiffFileTreeWidth(raw.combinedDiffFileTreeWidth)
  }
  const groupBy = parseGroupBy(raw.groupBy)
  if (groupBy !== undefined) {
    out.groupBy = groupBy
  }
  const sortBy = parseSortBy(raw.sortBy)
  if (sortBy !== undefined) {
    out.sortBy = sortBy
  }
  const collapsedGroups = parseCollapsedGroups(raw.collapsedGroups)
  if (collapsedGroups !== undefined) {
    out.collapsedGroups = collapsedGroups
  }
  if (typeof raw.hideSleepingWorkspaces === 'boolean') {
    out.hideSleepingWorkspaces = raw.hideSleepingWorkspaces
  }
  if (typeof raw.alwaysShowDefaultBranchWorkspace === 'boolean') {
    out.alwaysShowDefaultBranchWorkspace = raw.alwaysShowDefaultBranchWorkspace
  }
  if (typeof raw.hideDefaultBranchWorkspace === 'boolean') {
    out.hideDefaultBranchWorkspace = raw.hideDefaultBranchWorkspace
  }
  if (typeof raw.hideAutomationGeneratedWorkspaces === 'boolean') {
    out.hideAutomationGeneratedWorkspaces = raw.hideAutomationGeneratedWorkspaces
  }
  if (typeof raw.hideCliCreatedWorkspaces === 'boolean') {
    out.hideCliCreatedWorkspaces = raw.hideCliCreatedWorkspaces
  }
  if (typeof raw.hideDetachedHeadWorkspaces === 'boolean') {
    out.hideDetachedHeadWorkspaces = raw.hideDetachedHeadWorkspaces
  }
  if (typeof raw.hideWorkspacesFromOtherDevices === 'boolean') {
    out.hideWorkspacesFromOtherDevices = raw.hideWorkspacesFromOtherDevices
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** Extract sanitized per-window chrome fields from a full or partial PersistedUIState. */
export function pickWindowChromeUIState(ui: Partial<PersistedUIState>): WindowChromeUIState {
  return parseWindowChromeUIState(ui) ?? {}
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
  return {
    ...state,
    ...(state.collapsedGroups ? { collapsedGroups: [...state.collapsedGroups] } : {})
  }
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

/** True when any shared (non-per-window, non-activeView) field differs between two PersistedUIState snapshots. */
export function hasSharedPersistedUIChange(
  previous: PersistedUIState,
  next: PersistedUIState
): boolean {
  const prevEntries = new Map<string, unknown>(Object.entries(previous))
  const nextEntries = new Map<string, unknown>(Object.entries(next))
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
