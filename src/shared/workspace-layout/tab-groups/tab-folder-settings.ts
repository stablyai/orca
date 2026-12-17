export type TabFolderSettings = {
  /** Off draws each pane's tabs as one flat strip; stored tab groups stay and come back when on. Defaults on. */
  tabFoldersEnabled: boolean
}

/** Store-free so code the store itself loads can read it. */
export function areTabFoldersEnabled(state: {
  settings: Pick<TabFolderSettings, 'tabFoldersEnabled'> | null
}): boolean {
  return state.settings?.tabFoldersEnabled !== false
}
