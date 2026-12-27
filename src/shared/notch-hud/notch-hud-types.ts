/** What the macOS notch helper reads from Orca (over stdin, one JSON object per line). */
export type NotchHudSessionState = 'working' | 'waiting' | 'done'

export type NotchHudSession = {
  id: string
  agent: string
  agentLabel?: string
  iconPng?: string
  title: string
  state: NotchHudSessionState
  startedAt?: number
  detail?: string
  /** The final answer of a finished turn, shown in the completion popup. */
  result?: string
  workspace?: string
  branch?: string
  /** Bot display name when the session belongs to a bot. */
  bot?: string
}

export type NotchHudUsage = {
  provider: string
  providerLabel?: string
  iconPng?: string
  plan?: string
  /** Primary grouped pool label (e.g. "Gemini"), matching UsageRosterRowSummary. */
  model?: string
  /** Urgent secondary pool flag shown before the primary pool (e.g. "Claude/GPT 100%"). */
  scopedFlag?: string
  /** Consumed percentage 0–100 (for meter fill and health color); omitted when no reading. */
  percent?: number
  /** Formatted percentage text respecting Orca's Used/Remaining preference (e.g. "47%"). */
  valueText?: string
  resetsAt?: number
  note?: string
}

export type NotchHudStrings = {
  runningNow: string
  summary: string
  noActiveSessions: string
  usageTitle: string
  usedLabel: string
  usageUnavailable: string
  showAllSessions: string
  showAllAgents: string
  showLess: string
  openOrca: string
  notchSettings: string
  botBadge: string
  done: string
  allActivity: string
  taskComplete: string
}

export type NotchHudState = {
  type: 'state'
  /** Orca's resolved UI language, e.g. "zh", "zh-Hant", "ja", "ko", "en". */
  language: string
  strings?: NotchHudStrings
  sessions: NotchHudSession[]
  usage: NotchHudUsage[]
}

/** What the helper sends back; main forwards it to the renderer. */
export type NotchHudAction = {
  type: 'action'
  action: 'open' | 'open-session' | 'open-settings' | 'open-usage'
  /** Pane key for open-session. */
  id?: string
}
