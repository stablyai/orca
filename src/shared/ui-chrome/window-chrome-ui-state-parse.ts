import { isSafePersistedRecordKey } from '../agent-session/view/pane-key-timestamp-record'
import { clampUIZoomLevel } from '../app-lifecycle/windows/ui-zoom-level'
import { normalizeBotChatFolds } from '../bots/chat-tree/bot-chat-tree'
import { normalizeBotSidebarView } from '../bots/sidebar/bot-sidebar-view'
import { clampEditorFontZoomLevel } from '../editor/editor-font-zoom'
import { clampMarkdownTocPanelWidth } from '../editor/markdown/markdown-toc-panel-width'
import { normalizeVisibleExecutionHostIds } from '../execution-host/execution-host'
import { clampNativeChatFontSize } from '../native-chat/settings/native-chat-appearance-settings'
import type { PersistedUIState } from '../orca-profiles/persisted-ui-state-types'
import { isPluginPanelTabKey } from '../plugins/frames/plugin-tab-key'
import { clampCombinedDiffFileTreeWidth } from '../source-control/diff/combined-diff-file-tree-width'
import {
  STATIC_RIGHT_SIDEBAR_TABS,
  type RightSidebarExplorerView,
  type RightSidebarTab
} from './ui-chrome-types'
import type { WindowChromeUIState } from './window-chrome-ui-state'
import { isPlainRecord } from '../validation/plain-record'

export const MIN_SIDEBAR_WIDTH = 220
export const MAX_LEFT_SIDEBAR_WIDTH = 500
export const MAX_RIGHT_SIDEBAR_WIDTH = 4000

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

function parseGroupBy(value: unknown): PersistedUIState['groupBy'] | undefined {
  if (value === 'parent') {
    return 'repo'
  }
  return value === 'none' ||
    value === 'workspace-status' ||
    value === 'repo' ||
    value === 'pr-status'
    ? value
    : undefined
}

function parseSortBy(value: unknown): PersistedUIState['sortBy'] | undefined {
  return value === 'name' ||
    value === 'smart' ||
    value === 'recent' ||
    value === 'repo' ||
    value === 'manual'
    ? value
    : undefined
}

function parseProjectOrderBy(value: unknown): PersistedUIState['projectOrderBy'] | undefined {
  return value === 'manual' || value === 'recent' ? value : undefined
}

function parseCollapsedGroups(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const seen = new Set<string>()
  const groups: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && !seen.has(item)) {
      seen.add(item)
      groups.push(item)
    }
  }
  return groups
}

/** Per-panel right sidebar widths; values clamp like the shared width and malformed entries are dropped. */
export function parseRightSidebarWidthByPanel(value: unknown): Record<string, number> | undefined {
  if (!isPlainRecord(value)) {
    return undefined
  }
  const widths: Record<string, number> = {}
  for (const [panel, raw] of Object.entries(value)) {
    const width = clampSidebarWidth(raw, MAX_RIGHT_SIDEBAR_WIDTH)
    if (width !== undefined && panel.length > 0 && isSafePersistedRecordKey(panel)) {
      widths[panel] = width
    }
  }
  if (Object.keys(widths).length > 0) {
    return widths
  }
  // An explicitly empty record is a secondary window's mask against the main window's resizes.
  return Object.keys(value).length === 0 ? widths : undefined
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
  const rightSidebarWidthByPanel = parseRightSidebarWidthByPanel(raw.rightSidebarWidthByPanel)
  if (rightSidebarWidthByPanel !== undefined) {
    out.rightSidebarWidthByPanel = rightSidebarWidthByPanel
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
  const groupBy = parseGroupBy(raw.groupBy)
  if (groupBy !== undefined) {
    out.groupBy = groupBy
  }
  const sortBy = parseSortBy(raw.sortBy)
  if (sortBy !== undefined) {
    out.sortBy = sortBy
  }
  const projectOrderBy = parseProjectOrderBy(raw.projectOrderBy)
  if (projectOrderBy !== undefined) {
    out.projectOrderBy = projectOrderBy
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
  if (typeof raw.hideBotCreatedWorkspaces === 'boolean') {
    out.hideBotCreatedWorkspaces = raw.hideBotCreatedWorkspaces
  }
  if (isPlainRecord(raw.botSidebarView)) {
    out.botSidebarView = normalizeBotSidebarView(raw.botSidebarView)
  }
  if (raw.botsVisibleHostIds === null) {
    out.botsVisibleHostIds = null
  } else if (Array.isArray(raw.botsVisibleHostIds)) {
    out.botsVisibleHostIds = normalizeVisibleExecutionHostIds(raw.botsVisibleHostIds)
  }
  if (isPlainRecord(raw.botChatFolds)) {
    out.botChatFolds = normalizeBotChatFolds(raw.botChatFolds)
  }
  const collapsedGroups = parseCollapsedGroups(raw.collapsedGroups)
  if (collapsedGroups !== undefined) {
    out.collapsedGroups = collapsedGroups
  }
  return Object.keys(out).length > 0 ? out : undefined
}
