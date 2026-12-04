import type { Automation } from './automation-definition'
import { hasAutomationSchedule } from '../automation-event-triggers'

export const PR_WATCH_MAX_CI_CONFLICT_CYCLES = 3
export const PR_WATCH_MAX_COMMENT_ONLY_WAKES = 10
export const PR_WATCH_INACTIVITY_CUTOFF_MS = 3 * 24 * 60 * 60 * 1000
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
  active?: true
  explicit?: true
  itemUid?: string
  knownHeadSha?: string
  prDraft?: boolean
  awaitingBotPush?: true
  lastOwnerEventId?: number
  terminal?: true
  ciConflictCycles: number
  commentOnlyWakes: number
  lastHumanActivityAt: number
  pausedReason?: PrWatchPauseReason
}

const PR_SUBJECT_RE = /^([\w.-]+)\/([\w.-]+)#([1-9]\d*)$/
const LIFECYCLE_EVENTS = new Set<string>(['ci_finished', ...PERSISTENT_PR_WATCH_EVENTS.slice(0, 5)])

export function normalizePrWatchSubject(raw: string): string | null {
  const m = PR_SUBJECT_RE.exec(raw.trim())
  return m ? `${m[1]}/${m[2]}#${m[3]}`.toLowerCase() : null
}

/** Auto-armed watches persist `enabled: false` + `active: true` so older builds never run them unguarded on rollback. */
export const isActiveManagedPrWatch = (a: Pick<Automation, 'prWatch'>): boolean =>
  Boolean(a.prWatch?.active && !a.prWatch.pausedReason && !a.prWatch.terminal)

/** Single GitHub PR subject a bot PR watch listens on (`includeOnce` also matches explicit one-shot `watch-pr` waits). */
export function watchedPrSubject(
  a: Pick<Automation, 'prWatch' | 'on' | 'once' | 'dtstart'>,
  includeOnce = false
): string | null {
  if (a.prWatch) {
    return normalizePrWatchSubject(a.prWatch.pr)
  }
  if ((!includeOnce && a.once) || hasAutomationSchedule(a) || !a.on?.length) {
    return null
  }
  const first = a.on[0]
  const pr =
    first?.source === 'github' && first.subject ? normalizePrWatchSubject(first.subject) : null
  const samePr = (t: (typeof a.on)[number]) =>
    t.source === 'github' && t.subject !== undefined && normalizePrWatchSubject(t.subject) === pr
  return pr && a.on.every(samePr) && a.on.some((t) => LIFECYCLE_EVENTS.has(t.event)) ? pr : null
}

export function createInitialPrWatch(
  input: Partial<AutomationPrWatch> & { pr: string; now: number }
): AutomationPrWatch {
  const { now, pr, ...rest } = input
  const defined = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined))
  return {
    ...defined,
    pr: normalizePrWatchSubject(pr) ?? pr.trim().toLowerCase(),
    ciConflictCycles: 0,
    commentOnlyWakes: 0,
    lastHumanActivityAt: now
  }
}
