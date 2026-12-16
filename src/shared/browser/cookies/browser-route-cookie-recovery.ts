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

// Electron invoke rejections preserve only the message. Only the code crosses a paired host boundary.
export class CookieRestoreFailure extends Error {
  constructor(
    readonly code: BrowserCookieRestoreCode,
    readonly recoveryId?: string
  ) {
    super(recoveryId ? `${code}:recovery=${recoveryId}` : code)
  }
}

export function cookieRecoveryId(reason?: string): string | undefined {
  return reason?.match(/:recovery=([a-f0-9-]{36})$/)?.[1]
}

export function cookieRestoreFailureCode(error: unknown): BrowserCookieRestoreCode | undefined {
  if (error instanceof CookieRestoreFailure) {
    return error.code
  }
  return error instanceof Error ? restoreCodes.find((code) => code === error.message) : undefined
}

export type BrowserRouteCookieFailure =
  | { jarId: string; recovered: true }
  | {
      jarId: string
      recovered?: false
      code: BrowserCookieRestoreCode
      hostLabel: string
      profileId: string
      profileLabel?: string
      recoveryId?: string
    }
