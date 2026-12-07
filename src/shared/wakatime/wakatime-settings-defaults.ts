import type { WakaTimeSettings } from './wakatime-types'

export const DEFAULT_WAKATIME_EXCLUDE_PATTERNS: readonly string[] = [
  'node_modules',
  'dist',
  'build',
  '.git',
  'out',
  '.next',
  'coverage'
]

export const DEFAULT_WAKATIME_API_URL = 'https://api.wakatime.com/api/v1'

export function getDefaultWakaTimeSettings(): WakaTimeSettings {
  return {
    enabled: false,
    apiUrl: '',
    statusBarEnabled: true,
    statusBarShowToday: true,
    statusBarShowActivity: true,
    trackEditor: true,
    trackTerminal: true,
    trackAgents: true,
    trackBrowser: true,
    browserTrackMode: 'domain',
    trackGitReview: true,
    syncAiHeartbeats: true,
    relayModeEnabled: false,
    relayTargetMode: 'open',
    relayProjects: [],
    relayPrimaryProjects: [],
    relayIntervalSeconds: 60,
    relayIntervalMaxSeconds: 240,
    relayIntervalMinutes: 1,
    relayIntervalMaxMinutes: 4,
    heartbeatIntervalSeconds: 120,
    flushIntervalSeconds: 30,
    debugLogging: false,
    excludePatterns: [...DEFAULT_WAKATIME_EXCLUDE_PATTERNS]
  }
}

function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback
  }
  return Math.max(min, Math.min(max, Math.round(value)))
}

function normalizeStringList(
  value: unknown,
  fallback: readonly string[],
  dedupe = false
): string[] {
  if (!Array.isArray(value)) {
    return [...fallback]
  }
  const cleaned = value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
  return dedupe ? Array.from(new Set(cleaned)) : cleaned
}

export function normalizeWakaTimeSettings(
  input: Partial<WakaTimeSettings> | undefined,
  base: WakaTimeSettings = getDefaultWakaTimeSettings()
): WakaTimeSettings {
  if (!input) {
    return {
      ...base,
      relayProjects: [...base.relayProjects],
      relayPrimaryProjects: [...base.relayPrimaryProjects],
      excludePatterns: [...base.excludePatterns]
    }
  }
  const bool = (v: unknown, fb: boolean): boolean => (typeof v === 'boolean' ? v : fb)
  const relayProjects = normalizeStringList(input.relayProjects, base.relayProjects, true)
  const relayProjectsLower = new Set(relayProjects.map((name) => name.toLowerCase()))
  const relayPrimaryProjects = normalizeStringList(
    input.relayPrimaryProjects,
    base.relayPrimaryProjects,
    true
  ).filter((name) => relayProjectsLower.has(name.toLowerCase()))
  const fallbackMinSec =
    typeof input.relayIntervalMinutes === 'number' && Number.isFinite(input.relayIntervalMinutes)
      ? input.relayIntervalMinutes * 60
      : base.relayIntervalSeconds
  const relayIntervalSeconds = clampInteger(input.relayIntervalSeconds, fallbackMinSec, 30, 1800)
  const fallbackMaxSec =
    typeof input.relayIntervalMaxMinutes === 'number' &&
    Number.isFinite(input.relayIntervalMaxMinutes)
      ? Math.max(relayIntervalSeconds, input.relayIntervalMaxMinutes * 60)
      : Math.max(relayIntervalSeconds, base.relayIntervalMaxSeconds)
  const relayIntervalMaxSeconds = clampInteger(
    input.relayIntervalMaxSeconds,
    fallbackMaxSec,
    relayIntervalSeconds,
    1800
  )
  const relayIntervalMinutes = Math.max(1, Math.min(30, Math.round(relayIntervalSeconds / 60)))
  const relayIntervalMaxMinutes = Math.max(
    relayIntervalMinutes,
    Math.min(30, Math.round(relayIntervalMaxSeconds / 60))
  )
  return {
    enabled: bool(input.enabled, base.enabled),
    apiUrl: typeof input.apiUrl === 'string' ? input.apiUrl.trim() : base.apiUrl,
    statusBarEnabled: bool(input.statusBarEnabled, base.statusBarEnabled),
    statusBarShowToday: bool(input.statusBarShowToday, base.statusBarShowToday),
    statusBarShowActivity: bool(input.statusBarShowActivity, base.statusBarShowActivity),
    trackEditor: bool(input.trackEditor, base.trackEditor),
    trackTerminal: bool(input.trackTerminal, base.trackTerminal),
    trackAgents: bool(input.trackAgents, base.trackAgents),
    trackBrowser: bool(input.trackBrowser, base.trackBrowser),
    browserTrackMode:
      input.browserTrackMode === 'domain' || input.browserTrackMode === 'url'
        ? input.browserTrackMode
        : base.browserTrackMode,
    trackGitReview: bool(input.trackGitReview, base.trackGitReview),
    syncAiHeartbeats: bool(input.syncAiHeartbeats, base.syncAiHeartbeats),
    relayModeEnabled: bool(input.relayModeEnabled, base.relayModeEnabled),
    relayTargetMode:
      input.relayTargetMode === 'open' || input.relayTargetMode === 'selected'
        ? input.relayTargetMode
        : base.relayTargetMode,
    relayProjects,
    relayPrimaryProjects,
    relayIntervalSeconds,
    relayIntervalMaxSeconds,
    relayIntervalMinutes,
    relayIntervalMaxMinutes,
    heartbeatIntervalSeconds: clampInteger(
      input.heartbeatIntervalSeconds,
      base.heartbeatIntervalSeconds,
      30,
      600
    ),
    flushIntervalSeconds: clampInteger(
      input.flushIntervalSeconds,
      base.flushIntervalSeconds,
      10,
      120
    ),
    debugLogging: bool(input.debugLogging, base.debugLogging),
    excludePatterns: normalizeStringList(input.excludePatterns, base.excludePatterns)
  }
}
