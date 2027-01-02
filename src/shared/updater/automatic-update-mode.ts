export const AUTOMATIC_UPDATE_MODES = ['off', 'notify', 'auto'] as const

export type AutomaticUpdateMode = (typeof AUTOMATIC_UPDATE_MODES)[number]

export const AUTO_UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
export const AUTO_UPDATE_HOURLY_CHECK_INTERVAL_MS = 60 * 60 * 1000

/** Delay until the next routine update check; a future timestamp means the clock moved back, so it is due now. */
export function nextAutoUpdateCheckDelayMs(
  lastCheckAt: number | null,
  now: number = Date.now(),
  intervalMs: number = AUTO_UPDATE_CHECK_INTERVAL_MS
): number {
  const ageMs = lastCheckAt === null ? Number.POSITIVE_INFINITY : now - lastCheckAt
  return ageMs < 0 ? 0 : Math.max(0, intervalMs - ageMs)
}

export type UpdateGlobalSettings = {
  /** Days a release must be public before Orca offers it; absent/0 offers releases immediately. */
  updateDelayDays?: number
  automaticUpdateMode?: AutomaticUpdateMode
  automaticUpdates?: boolean
  /** Opt-in: restart automatically after an update downloads when nothing would be interrupted. */
  autoRestartAfterUpdateWhenIdle?: boolean
  /** Whether Orca checks for updates to installed agent CLIs; absent/true enables checks. */
  checkAgentCliUpdates?: boolean
  agentCliUpdateMode?: AgentCliUpdateMode
  agentCliAutoUpdatePromptSeen?: boolean
  /** Main-owned: whether an unset mode means auto-update yet. */
  agentCliAutoUpdateDefault?: AgentCliAutoUpdateDefault
}

/** For installed agent CLIs; Orca's own updates use `AutomaticUpdateMode`. */
export type AgentCliUpdateMode = 'off' | 'remind' | 'auto'

/** 'on' once an unset mode means auto-update; until then, when a new user's quiet first day ends. */
export type AgentCliAutoUpdateDefault = 'on' | { installedVersion: string; startsAt: number }

function isAutomaticUpdateMode(value: unknown): value is AutomaticUpdateMode {
  return value === 'off' || value === 'notify' || value === 'auto'
}

export function normalizeAutomaticUpdateMode(
  mode: unknown,
  legacyAutomaticUpdates?: boolean
): AutomaticUpdateMode {
  const explicitMode = isAutomaticUpdateMode(mode) ? mode : null
  if (!explicitMode) {
    return legacyAutomaticUpdates === false ? 'notify' : 'auto'
  }
  if (
    typeof legacyAutomaticUpdates === 'boolean' &&
    legacyAutomaticUpdates !== (explicitMode === 'auto')
  ) {
    // Older builds only write the legacy boolean, so disagreement means it was written later.
    return legacyAutomaticUpdates ? 'auto' : 'notify'
  }
  return explicitMode
}

export function resolveAutomaticUpdateMode(
  settings?: {
    automaticUpdateMode?: unknown
    automaticUpdates?: boolean
  } | null
): AutomaticUpdateMode {
  return normalizeAutomaticUpdateMode(settings?.automaticUpdateMode, settings?.automaticUpdates)
}

export function automaticUpdateSettingsForMode(mode: AutomaticUpdateMode): {
  automaticUpdateMode: AutomaticUpdateMode
  automaticUpdates: boolean
} {
  return {
    automaticUpdateMode: mode,
    automaticUpdates: mode === 'auto'
  }
}

export function resolveAutoRestartAfterUpdateWhenIdle(
  settings?: {
    autoRestartAfterUpdateWhenIdle?: unknown
  } | null
): boolean {
  return settings?.autoRestartAfterUpdateWhenIdle === true
}
