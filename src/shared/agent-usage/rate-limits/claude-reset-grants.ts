export const CLAUDE_RESET_GRANT_ID_REGEX = /^[a-z0-9_-]{1,40}$/
export const CLAUDE_RESET_REQUEST_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/
export const CLAUDE_RESET_LIMIT_TYPES = [
  'five_hour',
  'seven_day',
  'seven_day_overage_included',
  'seven_day_opus',
  'seven_day_sonnet',
  'seven_day_cowork',
  'seven_day_omelette',
  'seven_day_oauth_apps'
] as const
export type ClaudeResetLimitType = (typeof CLAUDE_RESET_LIMIT_TYPES)[number]
export const CLAUDE_RESET_GRANT_KIND_ORDER = ['session', 'weekly', 'fable', 'full'] as const
export type ClaudeResetGrantKind = (typeof CLAUDE_RESET_GRANT_KIND_ORDER)[number]
export type ClaudeResetGrant = {
  id: string
  kind: ClaudeResetGrantKind
  resetsLeft: number
  endsAt: number | null
  clears: ClaudeResetLimitType[]
}
export type ClaudeResetGrantsState = {
  grants: ClaudeResetGrant[]
  exhausted: ClaudeResetLimitType[]
  atLimit?: boolean
  nextGrantId?: string | null
}
export type ClaudeRateLimitResetOutcome =
  | 'reset'
  | 'notLimited'
  | 'alreadyUsed'
  | 'cooldown'
  | 'ineligible'
  | 'notNext'
  | 'expired'
  | 'unavailable'
  | 'unconfirmed'
  | 'staleOffer'
  | 'authError'
  | 'rateLimited'
  | 'failed'
export type UseClaudeResetGrantRequest = {
  accountId: string | null
  grantId: string
  requestId: string
}
