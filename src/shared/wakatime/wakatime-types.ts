export const WAKATIME_CATEGORIES = [
  'coding',
  'building',
  'indexing',
  'debugging',
  'browsing',
  'running tests',
  'writing tests',
  'manual testing',
  'writing docs',
  'communicating',
  'code reviewing',
  'notes',
  'researching',
  'learning',
  'designing'
] as const

export type WakaTimeCategory = (typeof WAKATIME_CATEGORIES)[number]

export type WakaTimeEntityType = 'file' | 'app' | 'domain' | 'url'

export type WakaTimeActivitySource =
  | 'editor'
  | 'editor-save'
  | 'editor-read'
  | 'terminal'
  | 'agent'
  | 'git-review'
  | 'browser'
  | 'workspace'
  | 'relay'

export type WakaTimeOpenProject = {
  project: string
  projectFolder: string
  branch?: string
  isRemote: boolean
  hostId?: string
}

export type WakaTimeBrowserTrackMode = 'domain' | 'url'

export type WakaTimeRelayTargetMode = 'open' | 'selected'

export type WakaTimeApiKeySource = 'orca' | 'env' | 'wakatime-cfg' | 'vault' | 'none'

export type WakaTimeOAuthTokenSource = 'orca' | 'env' | 'none'

export type WakaTimeCliState = 'unknown' | 'checking' | 'downloading' | 'ready' | 'error'

export type WakaTimeConnectionState =
  | 'idle'
  | 'sending'
  | 'connected'
  | 'offline'
  | 'invalid-key'
  | 'config-error'
  | 'error'

export type WakaTimeSettings = {
  enabled: boolean
  apiUrl: string
  statusBarEnabled: boolean
  statusBarShowToday: boolean
  statusBarShowActivity: boolean
  trackEditor: boolean
  trackTerminal: boolean
  trackAgents: boolean
  trackBrowser: boolean
  browserTrackMode: WakaTimeBrowserTrackMode
  trackGitReview: boolean
  syncAiHeartbeats: boolean
  relayModeEnabled: boolean
  relayTargetMode: WakaTimeRelayTargetMode
  relayProjects: string[]
  relayIntervalMinutes: number
  relayIntervalMaxMinutes: number
  heartbeatIntervalSeconds: number
  flushIntervalSeconds: number
  debugLogging: boolean
  excludePatterns: string[]
}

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
    relayIntervalMinutes: 1,
    relayIntervalMaxMinutes: 5,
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
      excludePatterns: [...base.excludePatterns]
    }
  }
  const bool = (v: unknown, fb: boolean): boolean => (typeof v === 'boolean' ? v : fb)
  const relayIntervalMinutes = clampInteger(
    input.relayIntervalMinutes,
    base.relayIntervalMinutes,
    1,
    30
  )
  const relayIntervalMaxMinutes = clampInteger(
    input.relayIntervalMaxMinutes,
    Math.max(relayIntervalMinutes, base.relayIntervalMaxMinutes),
    relayIntervalMinutes,
    30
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
    relayProjects: normalizeStringList(input.relayProjects, base.relayProjects, true),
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

export type WakaTimeActivityEvent = {
  entity: string
  entityType: WakaTimeEntityType
  category: WakaTimeCategory
  source: WakaTimeActivitySource
  isWrite?: boolean
  isUnsavedEntity?: boolean
  project?: string
  projectFolder?: string
  branch?: string
  language?: string
  lineNumber?: number
  cursorPos?: number
  linesInFile?: number
  isRemote?: boolean
  isAiActivity?: boolean
  time?: number
}

export type WakaTimeTodayBreakdownItem = {
  name: string
  text: string
  totalSeconds: number
}

export type WakaTimeTodaySummary = {
  text: string
  totalSeconds: number
  projects: WakaTimeTodayBreakdownItem[]
  categories: WakaTimeTodayBreakdownItem[]
  fetchedAt: number
  source?: 'oauth' | 'cli'
}

export type WakaTimePipelineStage =
  | 'enqueued'
  | 'skipped_disabled'
  | 'skipped_paused'
  | 'skipped_excluded'
  | 'skipped_throttled'
  | 'skipped_no_key'
  | 'send_started'
  | 'send_succeeded'
  | 'send_offline'
  | 'send_failed'

export type WakaTimePipelineEvent = {
  id: number
  timestamp: number
  stage: WakaTimePipelineStage
  source: WakaTimeActivitySource | 'system'
  entity: string
  category?: WakaTimeCategory
  detail?: string
}

export type WakaTimeCliCallRecord = {
  id: number
  timestamp: number
  kind: 'heartbeat' | 'today' | 'sync-ai' | 'version'
  exitCode: number | null
  durationMs: number
  heartbeatCount?: number
  error?: string
}

export type WakaTimeCurrentActivity = {
  entity: string
  entityLabel: string
  entityType: WakaTimeEntityType
  category: WakaTimeCategory
  source: WakaTimeActivitySource
  project: string | null
  branch: string | null
  updatedAt: number
}

export type WakaTimeStatusSnapshot = {
  enabled: boolean
  paused: boolean
  browserTrackMode?: WakaTimeBrowserTrackMode
  cliState: WakaTimeCliState
  cliVersion: string | null
  cliPath: string | null
  hasApiKey: boolean
  apiKeySource: WakaTimeApiKeySource
  hasOAuthToken: boolean
  oauthTokenSource: WakaTimeOAuthTokenSource
  apiUrl: string
  connectionState: WakaTimeConnectionState
  lastError: string | null
  today: WakaTimeTodaySummary | null
  currentActivity: WakaTimeCurrentActivity | null
  queuedCount: number
  sentCountSession: number
  activeAgentCount: number
  relayActive: boolean
  relayTargetMode?: WakaTimeRelayTargetMode
  relayProjects?: string[]
  openProjectCount: number
  lastSentAt: number | null
  recentEvents: WakaTimePipelineEvent[]
  recentCliCalls: WakaTimeCliCallRecord[]
}

export type WakaTimeHealthCheckItem = {
  id: string
  label: string
  status: 'ok' | 'warn' | 'error'
  detail: string
}

export type WakaTimeHealthCheckResult = {
  checkedAt: number
  ok: boolean
  items: WakaTimeHealthCheckItem[]
}
