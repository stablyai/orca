import type { Automation } from './automation-definition'
import { hasAutomationSchedule } from '../automation-event-triggers'

export const PR_WATCH_MAX_CI_CONFLICT_CYCLES = 3
export const PR_WATCH_MAX_COMMENT_ONLY_WAKES = 10
export const PR_WATCH_INACTIVITY_CUTOFF_MS = 3 * 24 * 60 * 60 * 1000
export const PR_WATCH_NO_CI_FALLBACK_MS = 30 * 60 * 1000

export const PERSISTENT_PR_WATCH_EVENTS = [
  'ci_failed',
  'ci_passed',
  'pr_conflicted',
  'pr_merged',
  'pr_closed',
  'pr_ready',
  'pr_pushed',
  'review',
  'review_comment',
  'comment'
] as const

export type PrWatchPauseReason = 'ci_conflict_cap' | 'comment_cap' | 'human_takeover'

export type AutomationPrWatch = {
  pr: string
  explicit?: true
  itemUid?: string
  knownHeadSha?: string
  /** True after a fix/review wake so the bot's own follow-up commit is not flagged as human takeover. */
  awaitingBotPush?: true
  ciConflictCycles: number
  commentOnlyWakes: number
  lastHumanActivityAt: number
  noCiFallbackAt?: number
  pausedReason?: PrWatchPauseReason
}

const PR_SUBJECT_RE = /^([\w.-]+)\/([\w.-]+)#([1-9]\d*)$/
const LIFECYCLE_EVENTS = new Set<string>(['ci_finished', ...PERSISTENT_PR_WATCH_EVENTS.slice(0, 5)])

export function normalizePrWatchSubject(raw: string): string | null {
  const m = PR_SUBJECT_RE.exec(raw.trim())
  return m ? `${m[1]}/${m[2]}#${m[3]}`.toLowerCase() : null
}

/** The single GitHub PR subject a persistent PR watch listens on, or null for any other automation. */
export function watchedPrSubject(
  a: Pick<Automation, 'prWatch' | 'on' | 'once' | 'dtstart'>
): string | null {
  if (a.prWatch) {
    return normalizePrWatchSubject(a.prWatch.pr)
  }
  if (a.once || hasAutomationSchedule(a) || !a.on?.length) {
    return null
  }
  const first = a.on[0]
  const pr =
    first?.source === 'github' && first.subject ? normalizePrWatchSubject(first.subject) : null
  const samePr = (t: (typeof a.on)[number]) =>
    t.source === 'github' && t.subject !== undefined && normalizePrWatchSubject(t.subject) === pr
  return pr && a.on.every(samePr) && a.on.some((t) => LIFECYCLE_EVENTS.has(t.event)) ? pr : null
}

export function createInitialPrWatch(input: {
  pr: string
  now: number
  explicit?: true
  itemUid?: string
  knownHeadSha?: string
}): AutomationPrWatch {
  return {
    pr: normalizePrWatchSubject(input.pr) ?? input.pr.trim().toLowerCase(),
    ...(input.explicit ? { explicit: true as const } : {}),
    ...(input.itemUid ? { itemUid: input.itemUid } : {}),
    ...(input.knownHeadSha ? { knownHeadSha: input.knownHeadSha } : {}),
    ciConflictCycles: 0,
    commentOnlyWakes: 0,
    lastHumanActivityAt: input.now,
    noCiFallbackAt: input.now + PR_WATCH_NO_CI_FALLBACK_MS
  }
}
