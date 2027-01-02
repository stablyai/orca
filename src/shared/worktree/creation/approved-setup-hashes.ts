/** Setup content hashes a client approved; hosts run shared setup only for a created worktree that matches one. */
export type ApprovedSetupHashes = {
  /** The content confirmed for this create. */
  approvedSetupHash?: string
  /** Earlier approvals for the repo, so a branch with a previously approved script still runs setup. Older hosts ignore it. */
  approvedSetupHashes?: string[]
}

export function pickApprovedSetupHashes(source: ApprovedSetupHashes): ApprovedSetupHashes {
  return {
    ...(source.approvedSetupHash !== undefined
      ? { approvedSetupHash: source.approvedSetupHash }
      : {}),
    ...(source.approvedSetupHashes?.length
      ? { approvedSetupHashes: source.approvedSetupHashes }
      : {})
  }
}

/** What a create's trust check found out, for the window that creates. */
export type CheckedSetupApproval = ApprovedSetupHashes & {
  /** Setup is skipped only because it could not be checked, or `orca.yaml` is broken. Never sent to the host. */
  setupNotChecked?: true | 'unreadable'
  /** orca.yaml went unreviewed because this window's own script replaces it. Never sent to the host. */
  setupNeedsClientScript?: true
}

export function pickCheckedSetupApproval(source: CheckedSetupApproval): CheckedSetupApproval {
  return {
    ...pickApprovedSetupHashes(source),
    ...(source.setupNotChecked ? { setupNotChecked: source.setupNotChecked } : {}),
    ...(source.setupNeedsClientScript ? { setupNeedsClientScript: true } : {})
  }
}
