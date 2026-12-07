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
  /** Usable, unexpired, non-paused grants kept in the server's list order. */
  grants: ClaudeResetGrant[]
  exhausted: ClaudeResetLimitType[]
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
  (u.session?.usedPercent ?? 0) >= 100 ||
  (u.weekly?.usedPercent ?? 0) >= 100 ||
  (u.fableWeekly?.usedPercent ?? 0) >= 100

export function summarizeClaudeResetCredits(
  state: ClaudeResetGrantsState
): { availableCount: number; nextExpiresAt: number | null } | null {
  let availableCount = 0
  let nextExpiresAt: number | null = null
  for (const grant of state.grants) {
    if (grant.resetsLeft <= 0) {
      continue
    }
    availableCount += grant.resetsLeft
    if (grant.endsAt !== null && (nextExpiresAt === null || grant.endsAt < nextExpiresAt)) {
      nextExpiresAt = grant.endsAt
    }
  }
  return availableCount > 0 ? { availableCount, nextExpiresAt } : null
}

export const grantRefillsClaudeLimit = (
  grant: Pick<ClaudeResetGrant, 'kind' | 'clears'>,
  limit: ClaudeResetLimitType
): boolean => grant.clears.includes(limit) || (limit === 'seven_day' && grant.kind === 'fable')

function isExhaustedLiveWindow(
  win: ClaudeUsageWindowLike | null | undefined,
  now: number
): boolean {
  return (
    win !== null &&
    win !== undefined &&
    win.usedPercent >= 100 &&
    (typeof win.resetsAt !== 'number' || win.resetsAt > now)
  )
}

export function getClaudeExhaustedLimits(
  usage: ClaudeUsageWindowsLike,
  now = Date.now()
): ClaudeResetLimitType[] {
  const liveByLimit: Partial<Record<ClaudeResetLimitType, ClaudeUsageWindowLike | null>> = {
    five_hour: usage.session,
    seven_day: usage.weekly,
    seven_day_overage_included: usage.fableWeekly
  }
  const result = (usage.claudeResetGrants?.exhausted ?? []).filter((limit) => {
    const win = liveByLimit[limit]
    return !win || isExhaustedLiveWindow(win, now)
  })
  const liveEntries: readonly [ClaudeResetLimitType, ClaudeUsageWindowLike | null | undefined][] = [
    ['five_hour', usage.session],
    ['seven_day', usage.weekly],
    ['seven_day_overage_included', usage.fableWeekly]
  ]
  for (const [limit, win] of liveEntries) {
    if (isExhaustedLiveWindow(win, now) && !result.includes(limit)) {
      result.push(limit)
    }
  }
  return result
}

function kindRank(kind: ClaudeResetGrantKind, hitLimit: ClaudeResetLimitType): number {
  if (MATCHING_KIND[hitLimit] === kind) {
    return -1
  }
  // At a weekly limit, Fable only frees what Fable spent, so keep it last.
  return hitLimit === 'seven_day' && kind === 'fable'
    ? CLAUDE_RESET_GRANT_KIND_ORDER.length
    : CLAUDE_RESET_GRANT_KIND_ORDER.indexOf(kind)
}

/** Offers for the currently exhausted Claude limits, picking within each kind in server order. */
export function getClaudeResetOffers(
  usage: ClaudeUsageWindowsLike,
  now = Date.now()
): ClaudeResetOffer[] {
  const grantsState = usage.claudeResetGrants
  const exhausted = grantsState?.grants.length ? getClaudeExhaustedLimits(usage, now) : []
  if (!grantsState || exhausted.length === 0) {
    return []
  }
  const primaryHit = exhausted[0]
  const byKind = new Map<
    ClaudeResetGrantKind,
    { chosen: ClaudeResetGrant; resetsLeft: number; hasNextGrant: boolean }
  >()
  for (const grant of grantsState.grants) {
    if (
      grant.resetsLeft <= 0 ||
      (grant.endsAt !== null && grant.endsAt <= now) ||
      !exhausted.some((limit) => grantRefillsClaudeLimit(grant, limit))
    ) {
      continue
    }
    const isNextGrant = grantsState.nextGrantId === grant.id
    const existing = byKind.get(grant.kind)
    if (!existing) {
      byKind.set(grant.kind, {
        chosen: grant,
        resetsLeft: grant.resetsLeft,
        hasNextGrant: isNextGrant
      })
      continue
    }
    existing.resetsLeft += grant.resetsLeft
    if (isNextGrant && !existing.hasNextGrant) {
      existing.chosen = grant
      existing.hasNextGrant = true
    }
  }
  return [...byKind.entries()]
    .sort(([a], [b]) => kindRank(a, primaryHit) - kindRank(b, primaryHit))
    .map(([kind, entry]) => ({
      kind,
      grantId: entry.chosen.id,
      resetsLeft: entry.resetsLeft,
      endsAt: entry.chosen.endsAt,
      hitLimit: primaryHit
    }))
}
