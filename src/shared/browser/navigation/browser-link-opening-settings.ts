export type BrowserLinkPlacement = 'beside-source' | 'current-group'

export type BrowserLinkOpeningSettings = {
  /** Links from Orca surfaces join the browser without taking focus from the pane they came from. */
  openLinksInAppInBackground?: boolean
  /** Where a link's automatically placed browser tab goes; optional for profiles saved before it existed. */
  openLinksInAppPlacement?: BrowserLinkPlacement
}

/** Explicit group targets stay strict; this only replaces automatic beside-source placement. */
export function opensLinksInCurrentGroup(
  settings: Pick<BrowserLinkOpeningSettings, 'openLinksInAppPlacement'> | null | undefined
): boolean {
  return settings?.openLinksInAppPlacement === 'current-group'
}
