export const CLAUDE_RESET_GRANT_ID_REGEX = /^[a-z0-9_-]{1,40}$/
export const CLAUDE_RESET_REQUEST_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/
export const CLAUDE_ORG_UUID_REGEX = /^[A-Za-z0-9_-]{1,128}$/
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
export type ClaudeResetOffer = {
  kind: ClaudeResetGrantKind
  grantId: string
  resetsLeft: number
  endsAt: number | null
  hitLimit: ClaudeResetLimitType
}
type ClaudeUsageWindowLike = { usedPercent: number; resetsAt?: number | null }
type ClaudeUsageWindowsLike = {
  session?: ClaudeUsageWindowLike | null
  weekly?: ClaudeUsageWindowLike | null
  fableWeekly?: ClaudeUsageWindowLike | null
  claudeResetGrants?: ClaudeResetGrantsState | null
}
const MATCHING_KIND: Partial<Record<ClaudeResetLimitType, ClaudeResetGrantKind>> = {
  five_hour: 'session',
  seven_day: 'weekly',
  seven_day_overage_included: 'fable'
}
export const isRetryableClaudeResetOutcome = (o: ClaudeRateLimitResetOutcome): boolean =>
  o === 'failed' || o === 'unconfirmed' || o === 'rateLimited'
export const hasExhaustedClaudeWindow = (u: ClaudeUsageWindowsLike): boolean =>
  Math.round(u.session?.usedPercent ?? 0) >= 100 ||
  Math.round(u.weekly?.usedPercent ?? 0) >= 100 ||
  Math.round(u.fableWeekly?.usedPercent ?? 0) >= 100

export function summarizeClaudeResetCredits(
  state: ClaudeResetGrantsState
): { availableCount: number; nextExpiresAt: number | null } | null {
  let availableCount = 0
  let nextExpiresAt: number | null = null
  for (const g of state.grants) {
    if (g.resetsLeft <= 0) {
      continue
    }
    availableCount += g.resetsLeft
    if (g.endsAt !== null && (nextExpiresAt === null || g.endsAt < nextExpiresAt)) {
      nextExpiresAt = g.endsAt
    }
  }
  return availableCount > 0 ? { availableCount, nextExpiresAt } : null
}

export const grantRefillsClaudeLimit = (
  grant: Pick<ClaudeResetGrant, 'kind' | 'clears'>,
  limit: ClaudeResetLimitType
): boolean => grant.clears.includes(limit) || (limit === 'seven_day' && grant.kind === 'fable')

const isExhaustedLiveWindow = (win: ClaudeUsageWindowLike | null | undefined, now: number) =>
  win != null &&
  Math.round(win.usedPercent) >= 100 &&
  (typeof win.resetsAt !== 'number' || win.resetsAt > now)

const isResetLiveWindow = (win: ClaudeUsageWindowLike | null | undefined, now: number) =>
  win != null && (win.usedPercent <= 0 || (typeof win.resetsAt === 'number' && win.resetsAt <= now))

export function getClaudeExhaustedLimits(
  usage: ClaudeUsageWindowsLike,
  now = Date.now()
): ClaudeResetLimitType[] {
  const live = new Map<ClaudeResetLimitType, ClaudeUsageWindowLike | null | undefined>([
    ['five_hour', usage.session],
    ['seven_day', usage.weekly],
    ['seven_day_overage_included', usage.fableWeekly]
  ])
  // Trust the server's exhausted list (e.g. at_limit at 94% weekly) unless the live window clearly reset.
  const result = (usage.claudeResetGrants?.exhausted ?? []).filter((l) => {
    const win = live.get(l)
    return !isResetLiveWindow(win, now)
  })
  for (const [limit, win] of live) {
    if (isExhaustedLiveWindow(win, now) && !result.includes(limit)) {
      result.push(limit)
    }
  }
  return result
}

// At a weekly limit, Fable only frees what Fable spent, so keep it last.
const kindRank = (kind: ClaudeResetGrantKind, hitLimit: ClaudeResetLimitType): number =>
  MATCHING_KIND[hitLimit] === kind
    ? -1
    : hitLimit === 'seven_day' && kind === 'fable'
      ? CLAUDE_RESET_GRANT_KIND_ORDER.length
      : CLAUDE_RESET_GRANT_KIND_ORDER.indexOf(kind)

export function getClaudeResetOffers(
  usage: ClaudeUsageWindowsLike,
  now = Date.now()
): ClaudeResetOffer[] {
  const state = usage.claudeResetGrants
  const exhausted = state?.grants.length ? getClaudeExhaustedLimits(usage, now) : []
  const fallbackAtLimit = state?.atLimit === true && state.exhausted.length === 0
  if (!state || !state.grants.length || (exhausted.length === 0 && !fallbackAtLimit)) {
    return []
  }
  const primaryHit: ClaudeResetLimitType = exhausted[0] ?? state.grants[0]?.clears[0] ?? 'seven_day'
  const byKind = new Map<
    ClaudeResetGrantKind,
    { chosen: ClaudeResetGrant; resetsLeft: number; hasNext: boolean }
  >()
  for (const g of state.grants) {
    if (
      g.resetsLeft <= 0 ||
      (g.endsAt !== null && g.endsAt <= now) ||
      (exhausted.length > 0 && !exhausted.some((l) => grantRefillsClaudeLimit(g, l)))
    ) {
      continue
    }
    const isNext = state.nextGrantId === g.id
    const cur = byKind.get(g.kind)
    if (!cur) {
      byKind.set(g.kind, { chosen: g, resetsLeft: g.resetsLeft, hasNext: isNext })
    } else {
      cur.resetsLeft += g.resetsLeft
      if (isNext && !cur.hasNext) {
        cur.chosen = g
        cur.hasNext = true
      }
    }
  }
  return [...byKind.entries()]
    .sort(([a], [b]) => kindRank(a, primaryHit) - kindRank(b, primaryHit))
    .map(([kind, e]) => ({
      kind,
      grantId: e.chosen.id,
      resetsLeft: e.resetsLeft,
      endsAt: e.chosen.endsAt,
      hitLimit: primaryHit
    }))
}
