export const COMMIT_MESSAGE_REQUIRED_REASON = 'Enter a commit message to commit' as const

export type CommitDisabledReason =
  | 'Resolve conflicts before committing'
  | 'Stage at least one file to commit'
  | typeof COMMIT_MESSAGE_REQUIRED_REASON

export type CommitEligibilityInputs = {
  stagedCount: number
  hasPartiallyStagedChanges: boolean
  hasMessage: boolean
  hasUnresolvedConflicts: boolean
  isCommitting: boolean
  isRemoteOperationActive: boolean
  isPullRequestOperationActive?: boolean
}

export function resolveCommitDisabledReason(
  inputs: Pick<
    CommitEligibilityInputs,
    'stagedCount' | 'hasPartiallyStagedChanges' | 'hasMessage' | 'hasUnresolvedConflicts'
  >
): CommitDisabledReason | null {
  if (inputs.hasUnresolvedConflicts) {
    return 'Resolve conflicts before committing'
  }
  if (inputs.stagedCount === 0) {
    return 'Stage at least one file to commit'
  }
  if (!inputs.hasMessage) {
    return COMMIT_MESSAGE_REQUIRED_REASON
  }
  return null
}

export function isCommitGloballyBusy(
  inputs: Pick<
    CommitEligibilityInputs,
    'isCommitting' | 'isRemoteOperationActive' | 'isPullRequestOperationActive'
  >
): boolean {
  return (
    inputs.isCommitting ||
    inputs.isRemoteOperationActive ||
    (inputs.isPullRequestOperationActive ?? false)
  )
}

export function canSubmitCommit(inputs: CommitEligibilityInputs): boolean {
  return !isCommitGloballyBusy(inputs) && resolveCommitDisabledReason(inputs) === null
}

// Allow typing through the empty-message blocker; in-flight work makes the field read-only instead.
export function isCommitMessageFieldDisabled(
  inputs: Parameters<typeof resolveCommitDisabledReason>[0]
): boolean {
  const commitDisabledReason = resolveCommitDisabledReason(inputs)
  return commitDisabledReason !== null && commitDisabledReason !== COMMIT_MESSAGE_REQUIRED_REASON
}
