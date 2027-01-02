import type { AutomationRunTrigger } from '../../automations/history/automation-run'

/** Day and price are those of execution on the selected host. Cache counts are disjoint. */
export type BotUsageTokens = {
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  /** Included in output. */
  reasoning: number
  total: number
  estimatedUsd: number | null
}

export type BotUsageRange = '7d' | '30d' | '90d'

export type BotUsageOrigin =
  | 'manual'
  | 'connector'
  | 'automation'
  | 'maintenance'
  | 'worker'
  | 'report'
  | 'question'
  | 'reply'
  | 'item'
  | 'unassigned'

export type BotUsageOutcome =
  | 'success'
  | 'failed'
  | 'cancelled'
  | 'running'
  | 'unknown'
  | 'skipped'
  | 'precheck'
  | 'notStarted'

export type BotUsageGap =
  | 'unsupported'
  | 'ambiguous'
  | 'disabled'
  | 'unmatched'
  | 'partial'
  | 'unavailable'

/** One execution. A turn can have several models or straddle local midnight. */
export type BotUsageTurn = {
  botId: string | null
  chatId: string | null
  turnId: string
  requestId: string | null
  itemId: string | null
  automationId: string | null
  attemptId: string | null
  retry: boolean
  origin: BotUsageOrigin
  outcome: BotUsageOutcome
  startedAt: number
  endedAt: number | null
  trigger: AutomationRunTrigger | null
  /** Provider duration may include time an approval was open. */
  durationMs: number | null
  approvalMs: number | null
  retryGapMs: number | null
  queueMs: number | null
  provider: string
  gap: BotUsageGap | null
  usage: (BotUsageTokens & { day: string; model: string | null })[]
}

export type BotRequestUsage = {
  from: string
  through: string
  /** Display labels never enter the export. */
  bots: { id: string; name: string }[]
  turns: BotUsageTurn[]
  providers: {
    provider: 'claude' | 'codex'
    enabled: boolean
    scannedAt: number | null
    observed: number
    unlinked: number
  }[]
  truncated: boolean
}
