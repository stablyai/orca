export const SETTINGS_FILE_NAME = 'settings.json'

/** What the file held for a key when Orca took a change it has not written to the file yet. */
export type PendingSettingBase = { base?: unknown; unknownBase?: true }

/** Saved in the profile database beside the last known value of every setting. */
export type SettingsFileState = {
  /** Keys the file decides for this profile. A key a later release adds is copied in first. */
  governed: string[]
  /** Changes the file does not hold yet: they win until the file's own value changes. */
  pending: Record<string, PendingSettingBase>
  /** The rollout switched the file off; changes still wait here for it to come back. */
  paused?: true
}

export function isSettingsFileActive(state: SettingsFileState | undefined): boolean {
  return state !== undefined && state.paused !== true
}

/** Where the file stops being usable JSON. */
export type SettingsFileMistake = { line: number; repeatedKey?: string }

export type SettingsFileStatus = {
  path: string
  /** `path` with the host's actual home directory collapsed to `~`. */
  displayPath?: string
  /** `missing` is normal: nothing differs from the defaults yet. */
  state: 'ok' | 'missing' | 'unreadable'
  /** The system's reason the file could not be read. */
  readError?: string
  mistake?: SettingsFileMistake
  /** Why changes could not be saved to the file. */
  writeError?: string
  /** Changes kept on this computer until they can be saved to the file. */
  pendingCount: number
  /** Unknown or non-portable keys, left alone in the file. */
  ignoredKeys: string[]
  /** Portable keys whose value cannot be used, so the last good value stays. */
  invalidKeys: string[]
}
