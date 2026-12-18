// Why: inert blank-tab URL shared by main/renderer so the attach policy can allow just this one data URL and reject others.
export const TOPO_BROWSER_BLANK_URL = 'data:text/html,'

export function isBlankBrowserUrl(url: string): boolean {
  return url === 'about:blank' || url === TOPO_BROWSER_BLANK_URL
}
