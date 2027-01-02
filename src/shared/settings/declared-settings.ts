type OnOffSetting = {
  byDefault: boolean
  /** Its name in settings.json, or why it stays out of a file people share. See portable-settings.ts. */
  settingsFile:
    | string
    | { leftOut: 'permission' | 'account' | 'new-profiles-only' | 'changed-by-orca' }
  /** What phones, browsers and other paired devices may do with it. */
  clients:
    | 'no-access'
    | 'read'
    /** Only for settings `settings.update` replies already carry: older browsers copy a new one over their own. */
    | 'read-and-in-update-reply'
    /** Saved on the host that does the work. Phones may change it too, unless PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS lists it. */
    | 'change-on-host'
}

/** Clients are told `byDefault` for a missing value, which is wrong in a profile from before the setting. */
type NewProfilesOnlyStaysHere =
  | { settingsFile: string | { leftOut: 'permission' | 'account' | 'changed-by-orca' } }
  | { clients: 'no-access' }

/** On/off settings, one entry each: the type, default, settings.json name and access of paired devices follow from it. */
const DECLARED_SETTINGS = {
  diffWordWrap: { byDefault: false, settingsFile: 'diff.wordWrap', clients: 'no-access' },
  diffShowWhitespace: {
    byDefault: false,
    settingsFile: 'diff.showWhitespace',
    clients: 'read-and-in-update-reply'
  },
  /** Single-file diffs collapse unchanged regions, as the combined diff view already does. */
  diffCollapseUnchangedRegions: {
    byDefault: false,
    settingsFile: 'diff.collapseUnchangedLines',
    clients: 'no-access'
  },
  combinedDiffFileTreeVisibleByDefault: {
    byDefault: false,
    settingsFile: 'diff.showFileTree',
    clients: 'no-access'
  },
  /** Why: Codex's shared server runs every tab's hooks with the first tab's env; off opts new terminals back into it. */
  codexTerminalServerIsolation: {
    byDefault: true,
    settingsFile: { leftOut: 'permission' },
    clients: 'change-on-host'
  },
  /** Why: lets a saved GLM Coding Plan key track status-bar quota without overriding ZCode chat sign-in. */
  zcodePlanKeyUsageOnly: {
    byDefault: false,
    settingsFile: { leftOut: 'account' },
    clients: 'change-on-host'
  }
} as const satisfies Record<string, OnOffSetting & NewProfilesOnlyStaysHere>

type Declared = typeof DECLARED_SETTINGS
export type DeclaredSettings = { -readonly [K in keyof Declared]: boolean }
type InSettingsFile = {
  [K in keyof Declared]: Declared[K]['settingsFile'] extends string ? K : never
}[keyof Declared]

type WithAccess<Access extends OnOffSetting['clients']> = {
  [K in keyof Declared]: Declared[K]['clients'] extends Access ? K : never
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

/** The defaults of the settings that give paired devices exactly this access. */
export function declaredFor<Access extends OnOffSetting['clients']>(access: Access) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exactly the keys declared with this access.
  return Object.fromEntries(
    entries.flatMap(([key, { byDefault, clients }]) =>
      clients === access ? [[key, byDefault]] : []
    )
  ) as Record<WithAccess<Access>, boolean>
}
