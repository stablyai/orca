type OnOffSetting = {
  byDefault: boolean
  /** Its name in settings.json, or why it stays out of a file people share. See portable-settings.ts. */
  settingsFile: string | { leftOut: 'permission' | 'new-profiles-only' | 'changed-by-orca' }
}

/** On/off settings of this computer, one entry each: the type, default and settings.json name follow from it. */
export const DECLARED_SETTINGS = {
  diffWordWrap: { byDefault: false, settingsFile: 'diff.wordWrap' },
  diffShowWhitespace: { byDefault: false, settingsFile: 'diff.showWhitespace' },
  /** Single-file diffs collapse unchanged regions, as the combined diff view already does. */
  diffCollapseUnchangedRegions: { byDefault: false, settingsFile: 'diff.collapseUnchangedLines' },
  combinedDiffFileTreeVisibleByDefault: { byDefault: false, settingsFile: 'diff.showFileTree' }
} as const satisfies Record<string, OnOffSetting>

type Declared = typeof DECLARED_SETTINGS
export type DeclaredSettings = { -readonly [K in keyof Declared]: boolean }
type InSettingsFile = {
  [K in keyof Declared]: Declared[K]['settingsFile'] extends string ? K : never
}[keyof Declared]

const entries: readonly (readonly [string, OnOffSetting])[] = Object.entries(DECLARED_SETTINGS)

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: one default for each declared key.
export const DECLARED_DEFAULTS = Object.fromEntries(
  entries.map(([key, { byDefault }]) => [key, byDefault])
) as DeclaredSettings

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exactly the keys whose settingsFile is a name.
export const DECLARED_SETTINGS_FILE_NAMES = Object.fromEntries(
  entries.flatMap(([key, { settingsFile }]) =>
    typeof settingsFile === 'string' ? [[key, settingsFile]] : []
  )
) as Record<InSettingsFile, string>
