// What a client shows of a workspace main owns: the view facts session.tabs rows take from it.
// Each report names a workspace whole; layout (tabs, groups, panes) always comes from main.

import type { RuntimeMobileSessionBrowserTab } from '../remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { BrowserPageInventoryEntry } from '../browser/runtime/browser-page-inventory'

export type ReportedEditorFile = { isDirty?: true; isUntitled?: true; draftVersion?: string }

export type ReportedWorkspaceView = {
  /** The group the client shows; null when it shows none. */
  activeGroupId: string | null
  /** Group id → the tab it shows. */
  activeTabByGroup?: Record<string, string | null>
  recentTabsByGroup?: Record<string, string[]>
  /** Terminal tab id → its focused and expanded pane. */
  focusedLeafByTab?: Record<string, string | null>
  expandedLeafByTab?: Record<string, string | null>
  /** Open-file id (the editor tab's entity id) → its unsaved state. Never a draft's text. */
  editorFiles?: Record<string, ReportedEditorFile>
}

/** The local window's report: the shared view plus facts only it holds today. */
export type WindowWorkspaceView = ReportedWorkspaceView & {
  /** COMPAT(layout-owner) temporary window field: pane key → a launch prompt not yet sent. Removed when main records launch drafts. */
  launchDrafts?: Record<string, { text: string; createdAt: number }>
  /** COMPAT(layout-owner) temporary window field: browser rows whole, with live page state main does not read yet. */
  browserRows?: RuntimeMobileSessionBrowserTab[]
  browserPageInventory?: BrowserPageInventoryEntry[]
}
