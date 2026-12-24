import type { BrowserTabSplitDirection } from './browser-tab-split-direction'

// Payload of main's `browser:requestTabCreate` IPC to the renderer that owns the window.
export type BrowserTabCreateRequest = {
  requestId: string
  url: string
  worktreeId?: string
  browserPageId?: string
  sessionProfileId?: string | null
  sessionPartition?: string
  /** Main registry's configured default profile when sessionProfileId is omitted; avoids async Settings race. */
  hostDefaultProfileId?: string | null
  hostDefaultPartition?: string
  activate?: boolean
  fallbackWorktreeId?: string
  /** Opens a paired server's This-device tab beside this client-hosted page in its route session. */
  clientHostedSourcePageId?: string
  split?: BrowserTabSplitDirection
  splitFromTabId?: string
  /** Layout owner: an existing tab the page joins; a new tab when the window has no such tab. */
  browserTabId?: string
  /** Layout owner: the group the new tab lands in, when live on this window. */
  targetGroupId?: string
  /** Layout owner: the tab-bar entry the new tab follows in its group. */
  afterTabId?: string
  /** The tab the call came from: the new tab joins that tab's folder. Absent: no folder. */
  openedFromTabId?: string
}
