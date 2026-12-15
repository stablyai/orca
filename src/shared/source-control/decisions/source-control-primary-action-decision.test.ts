import { describe, expect, it } from 'vitest'
import type { HostedReviewCreationEligibility } from '../hosted-review/hosted-review-contracts'
import {
  resolveSourceControlCommitAreaPrimaryActionDecision,
  resolveSourceControlDesktopCommitAreaPrimaryActionDecision
} from './source-control-primary-action-decision'
import type { SourceControlPrimaryActionDecisionInputs } from './source-control-primary-action-decision-types'

const CAN_CREATE_PR: HostedReviewCreationEligibility = {
  provider: 'github',
  review: null,
  canCreate: true,
  blockedReason: null,
  nextAction: null,
  reviewLookupOutcome: 'not_found'
}

// Clean tree on a published branch with nothing to push or pull.
function inputs(
  overrides: Partial<SourceControlPrimaryActionDecisionInputs> = {}
): SourceControlPrimaryActionDecisionInputs {
  return {
    stagedCount: 0,
    hasUnstagedChanges: false,
    hasStageableChanges: false,
    hasPartiallyStagedChanges: false,
    hasMessage: false,
    hasUnresolvedConflicts: false,
    isCommitting: false,
    isRemoteOperationActive: false,
    upstreamStatus: { hasUpstream: true, ahead: 0, behind: 0 },
    prState: null,
    hostedReviewCreation: CAN_CREATE_PR,
    ...overrides
  }
}

describe('desktop commit-area primary action', () => {
  it('becomes Create PR once nothing is left to commit, push or pull', () => {
    expect(resolveSourceControlDesktopCommitAreaPrimaryActionDecision(inputs())).toMatchObject({
      kind: 'create_pr',
      disabled: false
    })
  })

  it('keeps the earlier steps ahead of Create PR', () => {
    const push = inputs({ upstreamStatus: { hasUpstream: true, ahead: 2, behind: 0 } })
    expect(resolveSourceControlDesktopCommitAreaPrimaryActionDecision(push)).toMatchObject({
      kind: 'push'
    })
    const stage = inputs({ hasUnstagedChanges: true, hasStageableChanges: true })
    expect(resolveSourceControlDesktopCommitAreaPrimaryActionDecision(stage)).toMatchObject({
      kind: 'stage'
    })
  })

  it('stays a disabled Commit when a review cannot be created', () => {
    const blocked = inputs({
      hostedReviewCreation: { ...CAN_CREATE_PR, canCreate: false, blockedReason: 'existing_review' }
    })
    expect(resolveSourceControlDesktopCommitAreaPrimaryActionDecision(blocked)).toMatchObject({
      kind: 'commit',
      disabled: true
    })
  })

  it('drops Sync after an Orca rebase without promoting Force Push', () => {
    const diverged = inputs({
      hostedReviewCreation: null,
      upstreamStatus: { hasUpstream: true, ahead: 3, behind: 2 },
      suppressPullAfterRebase: true
    })
    expect(resolveSourceControlDesktopCommitAreaPrimaryActionDecision(diverged)).toMatchObject({
      kind: 'commit',
      titleIntent: 'nothing_to_commit',
      disabled: true
    })
    const patchEquivalent = inputs({
      upstreamStatus: {
        hasUpstream: true,
        ahead: 3,
        behind: 2,
        behindCommitsArePatchEquivalent: true
      },
      suppressPullAfterRebase: true
    })
    expect(
      resolveSourceControlDesktopCommitAreaPrimaryActionDecision(patchEquivalent)
    ).toMatchObject({ kind: 'push', labelIntent: 'force_push' })
  })

  it('offers Pull on whitespace twins, disabled Pull on ff-only twins, and Force Push only after a proven Orca rebase', () => {
    const twins = { hasUpstream: true, upstreamName: 'origin/topic', ahead: 1, behind: 1 }
    const decide = (
      step?: 'pull' | 'force_push' | 'ff_only',
      extra: Partial<Parameters<typeof inputs>[0]> = {}
    ) =>
      resolveSourceControlDesktopCommitAreaPrimaryActionDecision(
        inputs({
          upstreamStatus: twins,
          divergedTwinsNextStep: step,
          suppressPullAfterRebase: true,
          ...extra
        })
      )
    expect(decide('pull')).toMatchObject({ kind: 'pull', disabled: false })
    expect(decide('ff_only')).toMatchObject({
      kind: 'pull',
      labelIntent: 'pull',
      titleIntent: 'pull_ff_only',
      disabled: true,
      count: 1
    })
    // Dirty tree still prioritizes Stage/Commit over ff-only Pull.
    expect(
      decide('ff_only', { hasUnstagedChanges: true, hasStageableChanges: true })
    ).toMatchObject({ kind: 'stage', disabled: false })
    expect(decide('force_push')).toMatchObject({
      kind: 'push',
      labelIntent: 'force_push',
      titleIntent: 'force_push_replaces',
      requiresForceWithLease: true
    })
    // Mobile never sets the step and keeps its own Sync.
    expect(
      resolveSourceControlCommitAreaPrimaryActionDecision(inputs({ upstreamStatus: twins }))
    ).toMatchObject({ kind: 'sync' })
  })

  it('leaves the shared mobile commit-area decision without a Create PR face', () => {
    expect(resolveSourceControlCommitAreaPrimaryActionDecision(inputs())).toMatchObject({
      kind: 'commit',
      disabled: true
    })
  })
})
