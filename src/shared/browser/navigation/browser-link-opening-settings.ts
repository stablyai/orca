export type BrowserLinkOpenAs = 'split' | 'tab'

export type BrowserLinkOpeningSettings = {
  /** Ask before a plain web click in chat or an item when Orca is the default browser. */
  showChatWebLinkActions?: boolean
  /** Links from Orca surfaces join the browser without taking focus from the pane they came from. */
  openLinksInAppInBackground?: boolean
  /** Split opens a link's browser tab beside its pane, tab in its group; optional for profiles saved before it existed. */
  openLinksInAppPlacement?: BrowserLinkOpenAs
}

/** Explicit group targets stay strict; this only replaces automatic split-beside placement. */
export function opensLinksAsTab(
  settings: Pick<BrowserLinkOpeningSettings, 'openLinksInAppPlacement'> | null | undefined
): boolean {
  return settings?.openLinksInAppPlacement === 'tab'
}
