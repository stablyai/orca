// Why: inert blank-tab URL shared by main/renderer so the attach policy can allow just this one data URL and reject others.
export const ORCA_BROWSER_BLANK_URL = 'data:text/html,'

/** A This-device page's `<webview>` src that main strips, so its guest starts with no document. */
export const BROWSER_CLIENT_HISTORY_RESTORE_SRC = 'data:text/html,orca-browser-client-history'

export function isBlankBrowserUrl(url: string): boolean {
  return url === 'about:blank' || url === ORCA_BROWSER_BLANK_URL
}

// Page identity survives both desktop session saves and paired host placement recovery.
export function isEphemeralBrowserPageId(id: string): boolean {
  return /^ephemeral-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)
}
