import type { PRCheckDetail } from './check-types'

/** Only an immutable full commit ID can identify the provider read behind a check row. */
export function normalizePRCheckHeadSha(value: unknown): string | undefined {
  return typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value)
    ? value.toLowerCase()
    : undefined
}

/** A checks read can reach the next commit before the PR refreshes. */
export function getPRCheckRerunHeadSha(
  checks: readonly Pick<PRCheckDetail, 'observedHeadSha'>[],
  prHeadSha: string | undefined
): string | undefined {
  for (const check of checks) {
    const observed = normalizePRCheckHeadSha(check.observedHeadSha)
    if (observed) {
      return observed
    }
  }
  return prHeadSha
}
