import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  GitHubPRMergeabilityRecheck,
  MERGEABILITY_RECHECK_IDLE_ENTRIES,
  withGitHubPRMergeability,
  type GitHubPRMergeabilityRead
} from './pull-request-mergeability-recheck'
import { resolveSourceControlNextStep } from '../../../source-control/decisions/source-control-next-step-decision'
import type { PRInfo } from '../pull-request-types'

const KEY = 'https://github.com/o/r/pull/7'

function surface(visible: boolean, answers: (GitHubPRMergeabilityRead | null)[] = []) {
  return {
    read: vi.fn(async () => answers.shift() ?? { mergeable: 'UNKNOWN' as const }),
    isVisible: () => visible
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

it('gives N visible surfaces of one PR a single shared re-read, and hidden surfaces none', async () => {
  const recheck = new GitHubPRMergeabilityRecheck()
  const changed = vi.fn()
  recheck.onChange(changed)
  const visible = [1, 2, 3].map(() => surface(true, [{ mergeable: 'CONFLICTING' }]))
  for (const s of visible) {
    recheck.subscribe(KEY, s)
  }
  const hidden = surface(false)
  recheck.subscribe('https://github.com/o/r/pull/8', hidden)

  await vi.advanceTimersByTimeAsync(2_499)
  expect(visible.reduce((n, s) => n + s.read.mock.calls.length, 0)).toBe(0)
  await vi.runAllTimersAsync()

  expect(visible.reduce((n, s) => n + s.read.mock.calls.length, 0)).toBe(1)
  expect(recheck.resolved(KEY)).toMatchObject({ mergeable: 'CONFLICTING' })
  expect(changed).toHaveBeenCalledTimes(1)
  expect(hidden.read).not.toHaveBeenCalled()
})

it('caps reads at 3 per PR head and base across remounts, and a new head starts over', async () => {
  const recheck = new GitHubPRMergeabilityRecheck()
  const first = surface(true)
  recheck.subscribe(KEY, first, { headSha: 'h1' })()
  const s = surface(true)
  const unsubscribe = recheck.subscribe(KEY, s, { headSha: 'h1' })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(s.read).toHaveBeenCalledTimes(3)
  // Closing and reopening the PR, or another surface joining, starts no new reads.
  unsubscribe()
  const reopened = surface(true)
  const close = recheck.subscribe(KEY, reopened, { headSha: 'h1' })
  recheck.resume()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(reopened.read).not.toHaveBeenCalled()
  close()
  const pushed = surface(true, [{ mergeable: 'MERGEABLE', headSha: 'h2' }])
  recheck.subscribe(KEY, pushed, { headSha: 'h2' })
  await vi.advanceTimersByTimeAsync(2_500)
  expect(pushed.read).toHaveBeenCalledTimes(1)
  expect(recheck.resolved(KEY, { headSha: 'h2' })).toMatchObject({ mergeable: 'MERGEABLE' })
  expect(recheck.resolved(KEY, { headSha: 'h1' })).toBeNull()
})

it('keeps an answer for a reopened PR but drops it when the base moves', async () => {
  const recheck = new GitHubPRMergeabilityRecheck()
  const s = surface(true, [{ mergeable: 'MERGEABLE' }])
  recheck.subscribe(KEY, s, { headSha: 'h1', baseSha: 'b1' })()
  const open = recheck.subscribe(KEY, s, { headSha: 'h1', baseSha: 'b1' })
  await vi.advanceTimersByTimeAsync(2_500)
  open()
  expect(recheck.resolved(KEY, { headSha: 'h1', baseSha: 'b1' })).toMatchObject({
    mergeable: 'MERGEABLE'
  })
  const moved = surface(true, [{ mergeable: 'CONFLICTING' }])
  recheck.subscribe(KEY, moved, { headSha: 'h1', baseSha: 'b2' })
  expect(recheck.resolved(KEY, { headSha: 'h1', baseSha: 'b2' })).toBeNull()
  await vi.advanceTimersByTimeAsync(2_500)
  expect(recheck.resolved(KEY, { headSha: 'h1', baseSha: 'b2' })).toMatchObject({
    mergeable: 'CONFLICTING'
  })
})

it('drops a read in flight when the head changes and re-reads for the new head', async () => {
  const recheck = new GitHubPRMergeabilityRecheck()
  let finish: (value: GitHubPRMergeabilityRead) => void = () => {}
  const slow = {
    read: vi.fn(() => new Promise<GitHubPRMergeabilityRead>((resolve) => (finish = resolve))),
    isVisible: () => true
  }
  const a = recheck.subscribe(KEY, slow, { headSha: 'h1' })
  const b = recheck.subscribe(KEY, surface(true), { headSha: 'h1' })
  await vi.advanceTimersByTimeAsync(2_500)
  expect(slow.read).toHaveBeenCalledTimes(1)
  // Both surfaces move to the new head one at a time while the old read is still out.
  a()
  const next = surface(true, [{ mergeable: 'MERGEABLE', headSha: 'h2' }])
  recheck.subscribe(KEY, next, { headSha: 'h2' })
  b()
  finish({ mergeable: 'CONFLICTING', headSha: 'h1' })
  await vi.advanceTimersByTimeAsync(2_500)
  expect(next.read).toHaveBeenCalledTimes(1)
  expect(recheck.resolved(KEY, { headSha: 'h2' })).toMatchObject({ mergeable: 'MERGEABLE' })
})

it('never resolves from a reply with neither field, and reads nothing while automatic reads are off', async () => {
  let on = false
  const recheck = new GitHubPRMergeabilityRecheck(() => on)
  const s = surface(true, [{}, { mergeable: 'MERGEABLE' }])
  recheck.subscribe(KEY, s)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(s.read).not.toHaveBeenCalled()
  on = true
  recheck.resume()
  await vi.advanceTimersByTimeAsync(2_500)
  expect(recheck.resolved(KEY)).toBeNull()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(recheck.resolved(KEY)).toMatchObject({ mergeable: 'MERGEABLE' })
})

it('keeps a bounded number of closed PRs', () => {
  const recheck = new GitHubPRMergeabilityRecheck(() => false)
  for (let i = 0; i <= MERGEABILITY_RECHECK_IDLE_ENTRIES + 10; i += 1) {
    recheck.subscribe(`${KEY}/${i}`, surface(false))()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test reads the private map size.
  expect((recheck as unknown as { entries: Map<string, unknown> }).entries.size).toBe(
    MERGEABILITY_RECHECK_IDLE_ENTRIES
  )
})

it('moves the next step from blocked to merge once the answer settles', () => {
  const pr: PRInfo = {
    number: 7,
    title: 't',
    state: 'open',
    url: KEY,
    checksStatus: 'success',
    updatedAt: '',
    mergeable: 'UNKNOWN',
    mergeStateStatus: 'UNKNOWN'
  }
  const step = (answer: Parameters<typeof withGitHubPRMergeability>[1]) =>
    resolveSourceControlNextStep({
      local: {
        kind: 'commit',
        labelIntent: 'commit',
        titleIntent: 'commit_staged_changes',
        disabled: true
      },
      conflictOperation: null,
      hasUnresolvedConflicts: false,
      hasChangesToCommit: false,
      reviewCreation: 'unavailable',
      review: {
        kind: 'github',
        pr: withGitHubPRMergeability(pr, answer),
        failedChecks: 0,
        pendingChecks: 0
      }
    }).kind
  expect(step(null)).toBe('merge_blocked')
  expect(step({ mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' })).toBe('merge')
})
