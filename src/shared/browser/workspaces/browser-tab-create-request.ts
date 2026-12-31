import type { BrowserTabSplitDirection } from './browser-tab-split-direction'

// Payload of main's `browser:requestTabCreate` IPC to the renderer that owns the window.
export type BrowserTabCreateRequest = {
  requestId: string
  url: string
  worktreeId?: string
  /** The caller asked for this computer's network, so a paired host's workspace may take the page. */
  onThisDevice?: boolean
  /** With `onThisDevice`: a selector that may name a paired host's workspace. */
  thisDeviceSelector?: string
  /** With `onThisDevice`: the \\wsl.localhost folder whose workspace on a WSL host takes the page,
   * before the one `thisDeviceSelector` names. */
  thisDeviceWslFolder?: string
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
}
