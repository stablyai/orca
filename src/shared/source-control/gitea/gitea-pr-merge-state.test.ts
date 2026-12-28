// Guards Gitea merge-state and next-step decision invariants (blocking drafts/conflicts/reviews, never offering auto-merge).
import { describe, expect, it } from 'vitest'
import { resolveSourceControlNextStep } from '../decisions/source-control-next-step-decision'
import { resolveGiteaPRMergeState } from './gitea-pr-merge-state'

const IDLE_LOCAL = {
  kind: 'commit' as const,
  disabled: false,
  labelIntent: 'commit' as const,
  titleIntent: 'enter_commit_message' as const
}

describe('resolveGiteaPRMergeState', () => {
  it('marks open mergeable PRs as directly mergeable regardless of non-blocking check status', () => {
    expect(
      resolveGiteaPRMergeState({ state: 'open', status: 'success', mergeable: 'MERGEABLE' })
    ).toEqual({ kind: 'mergeable', directMergeAvailable: true })

    expect(
      resolveGiteaPRMergeState({ state: 'open', status: 'pending', mergeable: 'MERGEABLE' })
    ).toEqual({ kind: 'mergeable_checks_pending', directMergeAvailable: true })

    expect(
      resolveGiteaPRMergeState({ state: 'open', status: 'failure', mergeable: 'MERGEABLE' })
    ).toEqual({ kind: 'mergeable_checks_failed', directMergeAvailable: true })
  })

  it('blocks direct merge for draft, conflicts, requested changes, required review, and unknown status', () => {
    expect(
      resolveGiteaPRMergeState({ state: 'draft', status: 'success', mergeable: 'MERGEABLE' })
    ).toEqual({ kind: 'draft', directMergeAvailable: false })

    expect(
      resolveGiteaPRMergeState({ state: 'open', status: 'success', mergeable: 'CONFLICTING' })
    ).toEqual({ kind: 'conflicts', directMergeAvailable: false })

    expect(
      resolveGiteaPRMergeState({
        state: 'open',
        status: 'success',
        mergeable: 'MERGEABLE',
        reviewDecision: 'CHANGES_REQUESTED'
      })
    ).toEqual({ kind: 'changes_requested', directMergeAvailable: false })

    expect(
      resolveGiteaPRMergeState({
        state: 'open',
        status: 'success',
        mergeable: 'MERGEABLE',
        reviewDecision: 'REVIEW_REQUIRED'
      })
    ).toEqual({ kind: 'review_required', directMergeAvailable: false })

    expect(
      resolveGiteaPRMergeState({ state: 'open', status: 'neutral', mergeable: 'UNKNOWN' })
    ).toEqual({ kind: 'checking', directMergeAvailable: false })
  })
})

describe('resolveSourceControlNextStep for Gitea', () => {
  it('routes conflicts to resolve_conflicts, failing checks to fix_checks, and never offers auto-merge', () => {
    expect(
      resolveSourceControlNextStep({
        local: IDLE_LOCAL,
        conflictOperation: null,
        hasUnresolvedConflicts: false,
        hasChangesToCommit: false,
        reviewCreation: 'unavailable',
        review: {
          kind: 'gitea',
          review: { state: 'open', status: 'success', mergeable: 'CONFLICTING' },
          failedChecks: 0,
          pendingChecks: 0
        }
      })
    ).toEqual({ kind: 'resolve_conflicts', scope: 'review' })

    expect(
      resolveSourceControlNextStep({
        local: IDLE_LOCAL,
        conflictOperation: null,
        hasUnresolvedConflicts: false,
        hasChangesToCommit: false,
        reviewCreation: 'unavailable',
        review: {
          kind: 'gitea',
          review: { state: 'open', status: 'failure', mergeable: 'MERGEABLE' },
          failedChecks: 2,
          pendingChecks: 0
        }
      })
    ).toEqual({ kind: 'fix_checks', failedChecks: 2 })

    expect(
      resolveSourceControlNextStep({
        local: IDLE_LOCAL,
        conflictOperation: null,
        hasUnresolvedConflicts: false,
        hasChangesToCommit: false,
        reviewCreation: 'unavailable',
        review: {
          kind: 'gitea',
          review: {
            state: 'open',
            status: 'pending',
            mergeable: 'UNKNOWN',
            reviewDecision: 'REVIEW_REQUIRED'
          },
          failedChecks: 0,
          pendingChecks: 1
        }
      })
    ).toEqual({ kind: 'merge_blocked', mergeState: 'review_required' })

    expect(
      resolveSourceControlNextStep({
        local: IDLE_LOCAL,
        conflictOperation: null,
        hasUnresolvedConflicts: false,
        hasChangesToCommit: false,
        reviewCreation: 'unavailable',
        review: {
          kind: 'gitea',
          review: { state: 'open', status: 'success', mergeable: 'MERGEABLE' },
          failedChecks: 0,
          pendingChecks: 0
        }
      })
    ).toEqual({ kind: 'merge' })
  })
})
