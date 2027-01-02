import type { BrowserLoadStallEvent } from './browser-guest-events'
import { errorMessage } from '../../errors/error-message'
export const BROWSER_GUEST_PROTECTION_CHALLENGE = 'browser:guest-protection-challenge'
export const BROWSER_GUEST_PROTECTION_REPORT = 'browser:guest-protection-report'
export const BROWSER_GUEST_UNLOAD_TIMEOUT_MS = 5_000

export type BrowserGuestDiscardProtection = {
  webContentsId: number
  protection: 'discardable' | 'protected' | 'unknown' | 'gone'
  reason:
    | 'clean'
    | 'edits'
    | 'post'
    | 'audio'
    | 'frames'
    | 'capture'
    | 'observer'
    | 'gone'
    | 'held'
    | 'debugger'
    | 'devtools'
    | 'picture-in-picture'
    | 'pdf'
    | 'url'
    | 'notifications'
    | 'background-activity'
}

export type BrowserGuestDiscardProtectionChange = BrowserGuestDiscardProtection & {
  browserPageId: string
}

export type BrowserPageAttachFailureReason =
  | 'keychain_locked'
  | 'keychain_unavailable'
  | 'cookies_unread'
  | 'cookies_incomplete'
  | 'partition_unavailable'
  | 'profile_deleted'

/** Electron prefixes errors rejected by preparePageAttach with the IPC method name. */
export function browserPageAttachFailureReason(
  error: unknown
): BrowserPageAttachFailureReason | undefined {
  const message = errorMessage(error)
  for (const reason of ['keychain_locked', 'keychain_unavailable'] as const) {
    if (message.endsWith(`browser_session_cookie_restore_unread:${reason}`)) {
      return reason
    }
  }
  if (message.endsWith('browser_session_cookie_restore_incomplete')) {
    return 'cookies_incomplete'
  }
  if (message.endsWith('browser_profile_deleted')) {
    return 'profile_deleted'
  }
  if (message.endsWith('browser_page_partition_unavailable')) {
    return 'partition_unavailable'
  }
  return message.includes('browser_session_cookie_restore_unread') ? 'cookies_unread' : undefined
}

type BrowserPageAttachFailedEvent = {
  browserPageId: string
  attachToken: string
  webContentsId?: number
  reason?: BrowserPageAttachFailureReason
}

export type BrowserGuestDiscardApi = {
  reportGuestVisibility: (report: BrowserGuestVisibilityReport) => void
  reportGuestReadFavicon: (report: BrowserGuestReadFavicon) => void
  onGuestIdleDiscardDue: (callback: (request: BrowserGuestIdleDiscardRequest) => void) => () => void
  refuseGuestIdleDiscard: (request: BrowserGuestIdleDiscardRequest) => void
  preparePageAttach: (args: {
    browserPageId: string
    partition: string
    url: string
    /** Its wait for the profile's extensions already ended; another would outlast its deadline. */
    waited?: boolean
    /** Explicit user retry after a prior attach/restore timeout: allow a fresh wait window. */
    retry?: boolean
    /** An address entered while attaching takes precedence over the discarded page's history. */
    requested?: boolean
    /** Single-use main-minted token binding an opener's HTTP referrer to this initial load. */
    referrerToken?: string
  }) => Promise<string | { pendingRestore: string }>
  waitForPageRestore: (marker: string) => Promise<boolean>
  onPageAttachFailed: (callback: (event: BrowserPageAttachFailedEvent) => void) => () => void
  reserveGuestDiscard: (args: {
    browserPageId: string
    webContentsId: number
    policyToken?: BrowserGuestIdleDiscardToken
  }) => Promise<boolean>
  /** Remakes a This-device page Memory Saver freed; false when it was not freed. */
  wakeClientPage: (args: {
    browserPageId: string
    pageHostGeneration?: number
    freedOnly?: boolean
  }) => Promise<boolean>
  acknowledgeGuestRemoval: (args: {
    browserPageId: string
    webContentsId: number
  }) => Promise<boolean>
  getGuestDiscardProtection: (args: {
    browserPageId: string
    webContentsId: number
  }) => Promise<BrowserGuestDiscardProtection | null>
  onGuestDiscardProtectionChanged: (
    callback: (event: BrowserGuestDiscardProtectionChange) => void
  ) => () => void
  /** A page load that hasn't committed after a few seconds, and when it clears. */
  onLoadStall: (callback: (event: BrowserLoadStallEvent) => void) => () => void
}

export type BrowserGuestIdleDiscardToken = {
  rendererId: number
  generation: number
  /** Which request of this visibility episode; a late acknowledgment must not settle a newer one. */
  attempt?: number
}
/** A hosted page's loopback icon, which its pane read inside the guest. */
export type BrowserGuestReadFavicon = {
  browserPageId: string
  webContentsId: number
  documentUrl: string
  faviconUrl: string | null
}

export type BrowserGuestVisibilityReport = {
  browserPageId: string
  webContentsId: number
  generation: number
  visible: boolean | null
  documentToolsActive?: boolean
}
export type BrowserGuestIdleDiscardRequest = BrowserGuestVisibilityReport & {
  policyToken: BrowserGuestIdleDiscardToken
}
