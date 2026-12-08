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
  relayPrimaryProjects: string[]
  relayIntervalSeconds: number
  relayIntervalMaxSeconds: number
  relayIntervalMinutes: number
  relayIntervalMaxMinutes: number
  heartbeatIntervalSeconds: number
  flushIntervalSeconds: number
  debugLogging: boolean
  excludePatterns: string[]
}

export {
  DEFAULT_WAKATIME_API_URL,
  DEFAULT_WAKATIME_EXCLUDE_PATTERNS,
  getDefaultWakaTimeSettings,
  normalizeWakaTimeSettings
} from './wakatime-settings-defaults'

export type WakaTimeActivityEvent = {
  entity: string
  entityType: WakaTimeEntityType
  category: WakaTimeCategory
  source: WakaTimeActivitySource
  isWrite?: boolean
  isUnsavedEntity?: boolean
  project?: string
  projectFolder?: string
  explicitProject?: boolean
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
