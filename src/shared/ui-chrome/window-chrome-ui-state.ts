import { clampUIZoomLevel } from '../app-lifecycle/windows/ui-zoom-level'
import { persistedUIValuesEqual } from '../collections/persisted-ui-equality'
import { clampEditorFontZoomLevel } from '../editor/editor-font-zoom'
import { clampMarkdownTocPanelWidth } from '../editor/markdown/markdown-toc-panel-width'
import { clampNativeChatFontSize } from '../native-chat/settings/native-chat-appearance-settings'
import type { PersistedUIState } from '../orca-profiles/persisted-ui-state-types'
import { isPluginPanelTabKey } from '../plugins/frames/plugin-tab-key'
import { clampCombinedDiffFileTreeWidth } from '../source-control/diff/combined-diff-file-tree-width'
import {
  STATIC_RIGHT_SIDEBAR_TABS,
  type RightSidebarExplorerView,
  type RightSidebarTab
} from './ui-chrome-types'

export const MIN_SIDEBAR_WIDTH = 220
export const MAX_LEFT_SIDEBAR_WIDTH = 500
export const MAX_RIGHT_SIDEBAR_WIDTH = 4000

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
  'uiZoomLevel',
  'editorFontZoomLevel',
  'nativeChatFontSize',
  'markdownTocPanelWidth',
  'combinedDiffFileTreeWidth'
] as const satisfies readonly (keyof PersistedUIState)[]

export type PerWindowUIKey = (typeof PER_WINDOW_UI_KEYS)[number]

/** Per-window chrome overrides persisted with a secondary window's restore record. */
export type WindowChromeUIState = Partial<Pick<PersistedUIState, PerWindowUIKey>>

const PER_WINDOW_UI_KEY_SET: ReadonlySet<string> = new Set(PER_WINDOW_UI_KEYS)

export function isPerWindowUIKey(key: string): key is PerWindowUIKey {
  return PER_WINDOW_UI_KEY_SET.has(key)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function clampSidebarWidth(value: unknown, maxWidth: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined
  }
  return Math.min(maxWidth, Math.max(MIN_SIDEBAR_WIDTH, value))
}

export function parseRightSidebarTab(value: unknown): RightSidebarTab | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const staticTab = STATIC_RIGHT_SIDEBAR_TABS.find((tab) => tab === value)
  if (staticTab !== undefined) {
    return staticTab
  }
  // Accept valid plugin panel keys so restored tabs do not fall back to Explorer.
  return isPluginPanelTabKey(value) ? value : undefined
}

export function parseRightSidebarExplorerView(
  view: unknown,
  tab?: unknown
): RightSidebarExplorerView | undefined {
  if (view === 'files' || view === 'search') {
    return view
  }
  // Legacy Search tabs lack explorer view; explicit views still take precedence.
  if (tab === 'search') {
    return 'search'
  }
  return undefined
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
  const rightSidebarWidth = clampSidebarWidth(raw.rightSidebarWidth, MAX_RIGHT_SIDEBAR_WIDTH)
  if (rightSidebarWidth !== undefined) {
    out.rightSidebarWidth = rightSidebarWidth
  }
  const rightSidebarTab = parseRightSidebarTab(raw.rightSidebarTab)
  if (rightSidebarTab !== undefined) {
    out.rightSidebarTab = rightSidebarTab
  }
  const explorerView = parseRightSidebarExplorerView(raw.rightSidebarExplorerView, rightSidebarTab)
  if (explorerView !== undefined) {
    out.rightSidebarExplorerView = explorerView
  }
  if (raw.activityBarPosition === 'top' || raw.activityBarPosition === 'side') {
    out.activityBarPosition = raw.activityBarPosition
  }
  if (typeof raw.sidebarOpen === 'boolean') {
    out.sidebarOpen = raw.sidebarOpen
  }
  const sidebarWidth = clampSidebarWidth(raw.sidebarWidth, MAX_LEFT_SIDEBAR_WIDTH)
  if (sidebarWidth !== undefined) {
    out.sidebarWidth = sidebarWidth
  }
  if (typeof raw.statusBarVisible === 'boolean') {
    out.statusBarVisible = raw.statusBarVisible
  }
  if (typeof raw.uiZoomLevel === 'number' && Number.isFinite(raw.uiZoomLevel)) {
    out.uiZoomLevel = clampUIZoomLevel(raw.uiZoomLevel)
  }
  if (typeof raw.editorFontZoomLevel === 'number' && Number.isFinite(raw.editorFontZoomLevel)) {
    out.editorFontZoomLevel = clampEditorFontZoomLevel(raw.editorFontZoomLevel)
  }
  if (typeof raw.nativeChatFontSize === 'number' && Number.isFinite(raw.nativeChatFontSize)) {
    out.nativeChatFontSize = clampNativeChatFontSize(raw.nativeChatFontSize)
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
  return { ...state }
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
