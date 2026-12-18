import type { HostedReviewCreationEligibility } from './hosted-review-contracts'

export function negotiatedHostedReviewDraft(input: {
  provider: string
  draft?: boolean
  bitbucketDraftOptIn?: boolean
}): boolean | undefined {
  return input.provider === 'bitbucket'
    ? input.draft === true && input.bitbucketDraftOptIn === true
    : input.draft
}

export function normalizeLegacyBitbucketDraftRequest(input: unknown): unknown {
  if (
    typeof input === 'object' &&
    input !== null &&
    'provider' in input &&
    input.provider === 'bitbucket' &&
    'draft' in input &&
    input.draft === true &&
    (!('bitbucketDraftOptIn' in input) || input.bitbucketDraftOptIn !== true)
  ) {
    return { ...input, draft: false }
  }
  return input
}

export function negotiatedBitbucketDraftEligibility(
  eligibility: HostedReviewCreationEligibility
): HostedReviewCreationEligibility {
  return eligibility.provider === 'bitbucket' && eligibility.bitbucketDraftOptInSupported !== true
    ? { ...eligibility, bitbucketDraftCreationSupported: false }
    : eligibility
}
