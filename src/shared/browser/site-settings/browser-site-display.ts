/** A site's own color scheme; a site with none matches Orca's theme. */
export type BrowserSiteColorScheme = 'light' | 'dark'

/** What a browser profile remembers about how one site is shown. */
export type BrowserSiteDisplay = {
  zoomLevel?: number
  colorScheme?: BrowserSiteColorScheme
  /** Scale the page so its content spans the pane width. */
  fitWidth?: true
}

/** How the page in a tab is shown right now, for the browser menu. */
export type BrowserPageSiteDisplay = {
  /** Null for pages no site owns; neither setting applies to them. */
  site: string | null
  zoomLevel: number
  /** False while the site uses Default Zoom. */
  siteHasZoom: boolean
  colorScheme: BrowserSiteColorScheme | null
  /** Older hosts omit it. */
  fitWidth?: boolean
}

export function isBrowserSiteColorScheme(value: unknown): value is BrowserSiteColorScheme {
  return value === 'light' || value === 'dark'
}

/** Key http(s) by hostname (ignoring ports so localhost servers do not reset each other), and each file URL by its normalized path without query or fragment. Return null for opaque/blank/error pages. */
export function browserSiteDisplayKey(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'file:') {
      parsed.search = ''
      parsed.hash = ''
      return parsed.href
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.hostname || null
    }
  } catch {
    // Not a URL; no site.
  }
  return null
}
