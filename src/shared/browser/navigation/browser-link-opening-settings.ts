export type BrowserLinkOpenAs = 'split' | 'tab'

export type BrowserLinkOpeningSettings = {
  /** Links from Orca surfaces join the browser without taking focus from the pane they came from. */
  openLinksInAppInBackground?: boolean
  /** Split opens a link's browser tab beside its pane, tab in its group; optional for profiles saved before it existed. */
  openLinksInAppPlacement?: BrowserLinkOpenAs
  /** Installed browser for external opens; null or absent uses the OS default browser. */
  externalBrowserId?: string | null
}

/** Explicit group targets stay strict; this only replaces automatic split-beside placement. */
export function opensLinksAsTab(
  settings: Pick<BrowserLinkOpeningSettings, 'openLinksInAppPlacement'> | null | undefined
): boolean {
  return settings?.openLinksInAppPlacement === 'tab'
}
