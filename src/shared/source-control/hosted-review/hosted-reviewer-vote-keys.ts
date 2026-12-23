import type { HostedReviewerVote } from './hosted-review-contracts'

export function keyedHostedReviewerVotes(
  votes: readonly HostedReviewerVote[]
): { vote: HostedReviewerVote; key: string }[] {
  const occurrences = new Map<string, number>()
  return votes.map((vote) => {
    const identity = JSON.stringify(
      vote.id ? ['id', vote.id] : ['anonymous', vote.name, vote.decision]
    )
    // Identical anonymous entries cannot be distinguished across provider reads.
    const occurrence = occurrences.get(identity) ?? 0
    occurrences.set(identity, occurrence + 1)
    return { vote, key: JSON.stringify([identity, occurrence]) }
  })
}
