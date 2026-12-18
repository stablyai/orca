// Guards #71654: GitHub-computing PRs shown on many surfaces share one bounded re-read per PR head.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  GitHubPRMergeabilityRecheck,
  type GitHubPRMergeabilityRead
} from './pull-request-mergeability-recheck'

const KEY = 'https://github.com/o/r/pull/7'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

async function readsFor(
  surfaces: number,
  prs: number,
  visible: boolean,
  answer: GitHubPRMergeabilityRead
) {
  const recheck = new GitHubPRMergeabilityRecheck()
  let reads = 0
  let changes = 0
  recheck.onChange(() => {
    changes += 1
  })
  for (let pr = 0; pr < prs; pr += 1) {
    for (let i = 0; i < surfaces; i += 1) {
      recheck.subscribe(
        `${KEY}/${pr}`,
        {
          read: async () => {
            reads += 1
            return answer
          },
          isVisible: () => visible
        },
        { headSha: 'h1' }
      )
    }
  }
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  return { reads, changes }
}

it('reads a never-settling PR at most 3 times however many surfaces show it', async () => {
  const unknown = { mergeable: 'UNKNOWN' as const }
  expect(await readsFor(10, 1, true, unknown)).toEqual({ reads: 3, changes: 0 })
  expect(await readsFor(100, 1, true, unknown)).toEqual({ reads: 3, changes: 0 })
})

it('reads each shown PR once when it settles and hidden PRs never', async () => {
  const clean = { mergeable: 'MERGEABLE' as const, mergeStateStatus: 'CLEAN' }
  expect(await readsFor(3, 10, true, clean)).toEqual({ reads: 10, changes: 10 })
  expect(await readsFor(3, 100, true, clean)).toEqual({ reads: 100, changes: 100 })
  expect(await readsFor(3, 100, false, clean)).toEqual({ reads: 0, changes: 0 })
})
