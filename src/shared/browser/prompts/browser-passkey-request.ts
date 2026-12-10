/** Guest frame → main: whether the frame's document is waiting on a passkey (WebAuthn) request. */
export const BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL = 'browser:passkeyRequestPending'
/** Main → guest frame: cancel its pending passkey requests. */
export const BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL = 'browser:passkeyRequestCancel'
/** Main → renderer: a browser page started or stopped waiting on an unsupported passkey request. */
export const BROWSER_PASSKEY_REQUEST_CHANGED_CHANNEL = 'browser:passkey-request-changed'
/** Renderer → main: cancel pending passkey requests for a browser page. */
export const BROWSER_PASSKEY_REQUEST_CANCEL_PAGE_CHANNEL = 'browser:cancelPasskeyRequest'
/** Renderer → main: replay active passkey notices owned by the requesting renderer. */
export const BROWSER_PASSKEY_REQUEST_LIST_CHANNEL = 'browser:listPasskeyRequests'

export type BrowserPasskeyRequestNotice = {
  requestId: number
  origin: string
}

export type BrowserPasskeyRequestChangedEvent = {
  browserPageId: string
  request: BrowserPasskeyRequestNotice | null
}

/** Formats an http(s) origin as its host for UI copy; null for opaque or non-web origins. */
export function formatBrowserPasskeyOriginLabel(origin: string): string | null {
  try {
    const parsed = new URL(origin)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null
    }
    return parsed.host || null
  } catch {
    return null
  }
}

/** Keeps the top-level URL when same-origin, else opens the requesting popup/iframe http(s) origin. */
export function resolveBrowserPasskeyExternalUrl(pageUrl: string, requestOrigin: string): string {
  let parsedOrigin: URL
  try {
    parsedOrigin = new URL(requestOrigin)
  } catch {
    return pageUrl
  }
  if (
    (parsedOrigin.protocol !== 'https:' && parsedOrigin.protocol !== 'http:') ||
    !parsedOrigin.host
  ) {
    return pageUrl
  }
  try {
    const parsedPage = new URL(pageUrl)
    if (
      (parsedPage.protocol === 'https:' || parsedPage.protocol === 'http:') &&
      parsedPage.origin === parsedOrigin.origin
    ) {
      return pageUrl
    }
  } catch {
    // Blank or non-URL top-level page; fall back to the requesting origin.
  }
  return parsedOrigin.origin
}

/** What an agent should do about a page's pending passkey request. */
export function formatBrowserPasskeyRequest(origin: string, dismissCommand: string): string {
  return `${origin} is waiting for a passkey or security key, which you can't provide. Ask the user to finish it, or run \`${dismissCommand}\` to cancel it.`
}
