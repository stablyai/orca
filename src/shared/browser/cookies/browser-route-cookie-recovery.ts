const restoreCodes = [
  'browser_session_cookie_restore_unread',
  'browser_session_cookie_restore_unread:keychain_locked',
  'browser_session_cookie_restore_unread:unsupported_format',
  'browser_session_cookie_restore_unread:io_error',
  'browser_session_cookie_restore_unread:invalid_rows',
  'browser_session_cookie_restore_incomplete',
  'browser_session_cookie_restore_timeout'
] as const

export type BrowserCookieRestoreCode = (typeof restoreCodes)[number]

export function cookieRestoreFailureCode(error: unknown): BrowserCookieRestoreCode | undefined {
  return error instanceof Error ? restoreCodes.find((code) => code === error.message) : undefined
}

export type BrowserRouteCookieFailure = {
  code: BrowserCookieRestoreCode
  hostLabel: string
  profileId: string
  profileLabel?: string
  recoveryId?: string
}
