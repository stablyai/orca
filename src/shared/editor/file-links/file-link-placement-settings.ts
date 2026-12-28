export type FileLinkOpenAs = 'split' | 'tab'

export type FileLinkPlacementSettings = {
  /** Split opens a file link beside its pane, tab in its group; optional for profiles saved before it existed. */
  openFileLinksPlacement?: FileLinkOpenAs
}

/** Explicit group targets stay strict; this only replaces automatic beside-source placement. */
export function opensFileLinksAsTab(
  settings: Pick<FileLinkPlacementSettings, 'openFileLinksPlacement'> | null | undefined
): boolean {
  return settings?.openFileLinksPlacement === 'tab'
}
