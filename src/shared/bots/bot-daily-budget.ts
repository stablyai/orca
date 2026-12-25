import type { AgentJournalBotUsageOwner } from '../agent-session/journal/agent-journal-bot-usage-owner'

export type BotBudgetUnmeteredSource = {
  sessionId: string
  fence: number
  owner: AgentJournalBotUsageOwner | null
  observedAt: number
}

export type BotDailyBudgetPolicy = {
  botId: string
  enabled: boolean
  limitMicrousd: number
  timezone: string
  revision: number
}

export type BotDailyBudgetPolicyWrite = Omit<BotDailyBudgetPolicy, 'revision'> & {
  expectedRevision: number
}

export type BotDailyBudgetReason =
  | 'disabled'
  | 'available'
  | 'budget_exhausted'
  | 'accounting_unavailable'

export type BotDailyBudgetStatus = {
  botId: string
  policy: BotDailyBudgetPolicy | null
  basis: 'estimated_api_equivalent_usd'
  reason: BotDailyBudgetReason
  usedMicrousd: number
  unpricedEvents: number
  incompleteTurns: number
  coverageStartedAt: number
  dayStartsAt: number | null
  resetsAt: number | null
  observedAt: number
}

export type BotBudgetTokenCounts = {
  input: number
  cachedInput: number
  cacheWrite: number
  cacheWrite1h: number
  output: number
}

type BotBudgetUsageIdentity = {
  provider: 'claude' | 'codex'
  sourceId: string
  eventId: string
  turnItemId: string
  occurredAt: number
  model: string | null
}

export type BotBudgetSourceEvidence = {
  provider: 'claude' | 'codex'
  sourceId: string
  startsAtZero?: true
}

export type BotBudgetUsageObservation = BotBudgetUsageIdentity &
  (
    | { mode: 'incomplete' }
    | { mode: 'complete' }
    | {
        mode: 'cumulative'
        tokens: BotBudgetTokenCounts
        lastTokens?: BotBudgetTokenCounts
        complete?: boolean
        sourceStartsAtZero?: true
      }
    | {
        mode: 'checkpoint'
        costMicrousd: number | null
        resultIndex: number | null
        complete: boolean
        sourceStartsAtZero?: true
      }
  )

export type BotBudgetOperation =
  | { action: 'status'; botId: string }
  | { action: 'policy'; policy: BotDailyBudgetPolicyWrite }

export type BotBudgetOperationResult = { kind: 'bot-budget'; status: BotDailyBudgetStatus }

export type BotBudgetUnavailable = {
  botId: string
  sourceId: string
  now: number
  active: boolean
  incarnation?: string
  neverStarted?: true
}
