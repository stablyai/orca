import type { BrowserTabSplitDirection } from './browser-tab-split-direction'

// Payload of main's `browser:requestTabCreate` IPC to the renderer that owns the window.
export type BrowserTabCreateRequest = {
  requestId: string
  url: string
  worktreeId?: string
  browserPageId?: string
  sessionProfileId?: string | null
  sessionPartition?: string
  activate?: boolean
  fallbackWorktreeId?: string
  /** Opens a paired server's This-device tab beside this client-hosted page in its route session. */
  clientHostedSourcePageId?: string
  split?: BrowserTabSplitDirection
  splitFromTabId?: string
  /** Layout owner: an existing tab the page joins; a new tab when the window has no such tab. */
  browserTabId?: string
  /** Layout owner: the tab-bar entry the new tab follows in its group. */
  afterTabId?: string
}

/**
 * The renderer's answer when it cannot tell whether main's layout opened the tab (the call to main
 * failed): not a refusal, so main keeps the page's opening mark rather than free it.
 */
export const BROWSER_TAB_CREATE_UNCONFIRMED = 'browser_tab_create_unconfirmed'
