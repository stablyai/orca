import type {
  SourceControlPrimaryActionDecision,
  SourceControlPrimaryActionDecisionInputs
} from './source-control-primary-action-decision-types'

export function resolveUnpublishedSourceControlPrimaryAction({
  hasCommits = true,
  hasCurrentBranch,
  isPRStateLoading,
  prState
}: Pick<
  SourceControlPrimaryActionDecisionInputs,
  'hasCommits' | 'hasCurrentBranch' | 'isPRStateLoading' | 'prState'
>): SourceControlPrimaryActionDecision {
  if (!hasCommits) {
    return {
      kind: 'commit',
      labelIntent: 'commit',
      titleIntent: 'stage_file_to_commit',
      disabled: true
    }
  }

  if (!hasCurrentBranch) {
    return {
      kind: 'commit',
      labelIntent: 'commit',
      titleIntent: 'checkout_branch_before_publish',
      disabled: true
    }
  }

  if (isPRStateLoading) {
    return {
      kind: 'commit',
      labelIntent: 'commit',
      titleIntent: 'checking_review_status',
      disabled: true
    }
  }

  if (prState === 'merged') {
    return {
      kind: 'commit',
      labelIntent: 'commit',
      titleIntent: 'review_already_merged',
      disabled: true
    }
  }

  return {
    kind: 'publish',
    labelIntent: 'publish',
    titleIntent: 'publish_branch',
    disabled: false
  }
}
