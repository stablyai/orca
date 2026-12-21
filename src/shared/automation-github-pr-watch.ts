import type { AutomationEventTrigger } from './automation-event-triggers'
import { parseGitHubPrRefOrLink } from './bots/bot-items'

export const PR_WATCH_EVENTS = [
  'pr_conflicted',
  'pr_merged',
  'pr_closed',
  'review',
  'review_comment',
  'comment'
] as const

export type GitHubPRWatchSnapshot = {
  head: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  conflict: boolean | null
  ci: string
  recent: string[]
}

export type GitHubPRWatch = {
  subject: string
  repositoryId: string
  pullRequestId: string
  account: string
  environmentAuth?: true
  armedAt: number
  baseline: GitHubPRWatchSnapshot
  problem?: string
}

/** The CLI requests a fallback, but the host alone may stamp its identity and baseline. */
export function githubPRWatchRules(
  subject: string,
  rules: readonly AutomationEventTrigger[]
): AutomationEventTrigger[] {
  const expected = new Set<string>([
    ...PR_WATCH_EVENTS,
    ...(rules.some((rule) => rule.event === 'ci_finished')
      ? ['ci_finished']
      : ['ci_passed', 'ci_failed'])
  ])
  if (
    parseGitHubPrRefOrLink(subject) !== subject ||
    !rules.every(
      (rule) =>
        rule.source === 'github' &&
        rule.subject === subject &&
        Object.keys(rule).every((key) => ['id', 'source', 'event', 'subject'].includes(key)) &&
        expected.delete(rule.event)
    ) ||
    expected.size > 0
  ) {
    throw new Error('Only the native one-shot watch-pr rules can use the local GitHub fallback.')
  }
  return rules.flatMap((rule) =>
    rule.event === 'ci_failed'
      ? []
      : [rule.event === 'ci_passed' ? { ...rule, source: 'github', event: 'ci_finished' } : rule]
  )
}
