/** Setup content hashes a client approved; hosts run shared setup only for a created worktree that matches one. */
export type ApprovedSetupHashes = {
  /** The content confirmed for this create. */
  approvedSetupHash?: string
  /** Earlier approvals for the repo, so a branch with a previously approved script still runs setup. Older hosts ignore it. */
  approvedSetupHashes?: string[]
  /** Request review if committed trust rejects the created branch. Grants no approval. */
  reviewChangedSetup?: true
}

export function pickApprovedSetupHashes(source: ApprovedSetupHashes): ApprovedSetupHashes {
  return {
    ...(source.reviewChangedSetup ? { reviewChangedSetup: true as const } : {}),
    ...(source.approvedSetupHash !== undefined
      ? { approvedSetupHash: source.approvedSetupHash }
      : {}),
    ...(source.approvedSetupHashes?.length
      ? { approvedSetupHashes: source.approvedSetupHashes }
      : {})
  }
}
