import type { BrowserTabClientHost } from '../browser/client-hosting/browser-tab-client-host'
import type { NewGroupSplit } from './workspace-layout-command-types'

/** `openBrowserTab`: a window's drawn tab under its own ids, or a host's tab named by its page. */
export type OpenBrowserTabFields = {
  profileId?: string | null
  sessionPartition?: string | null
  groupId?: string
  /** Placement in the group: after this tab, else at this index, else at its end. */
  afterTabId?: string
  index?: number
  /** The id of a page that already runs; it names the tab too, as a host's page names its row. */
  pageId?: string
  /** The paired desktop that runs the page; a repeat open refreshes its `savedAt`. */
  clientHost?: BrowserTabClientHost
  /** The window's own ids for a tab it drew: its tab-bar entry and its browser record. */
  tabId?: string
  browserTabId?: string
  /** When the window drew the tab-bar entry and the browser record, so its later save matches. */
  createdAt?: number
  browserCreatedAt?: number
  split?: NewGroupSplit
}
