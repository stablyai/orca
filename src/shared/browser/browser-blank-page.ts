// Why: inert blank-tab URL shared by main/renderer so the attach policy can allow just this one data URL and reject others.
export const ORCA_BROWSER_BLANK_URL = 'data:text/html,'

/** A This-device page's `<webview>` src that main strips, so its guest starts with no document. */
export const BROWSER_CLIENT_HISTORY_RESTORE_SRC = 'data:text/html,orca-browser-client-history'

export function isBlankBrowserUrl(url: string): boolean {
  return url === 'about:blank' || url === ORCA_BROWSER_BLANK_URL
}
