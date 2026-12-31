export const SESSION_TAB_CLOSE_CANCELED_ERROR = 'session_tab_close_canceled'
export const SESSION_TAB_CLOSE_FAILED_ERROR = 'session_tab_close_failed'
export const SESSION_TAB_NOT_FOUND_ERROR = 'session_tab_not_found'
export const SESSION_TAB_CLOSE_TIMEOUT_ERROR = 'session_tab_close_timeout'
export const SESSION_TAB_CLOSE_PINNED_ERROR = 'session_tab_close_pinned'
export const EDITOR_TAB_UNSAVED_DRAFT_ERROR = 'editor_tab_has_unsaved_draft'

export type SessionTabCloseConsent = {
  /** The caller already confirmed this close: its pin, and losing its unsaved text. */
  force?: boolean
  /** The caller confirmed only the pin; unsaved text still refuses the close. */
  pinConfirmed?: boolean
}

export type SessionTabCloseRequest = SessionTabCloseConsent & {
  requestId: string
  tabId: string
  worktreeId: string
  expiresAt?: number
}

export type SessionTabCloseResponse = {
  requestId: string
  error?: string
}
