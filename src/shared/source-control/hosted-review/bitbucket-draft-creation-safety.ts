import { englishTranslate, type CopyTranslate } from '../../i18n/english-translate'
import { normalizeHostedReviewBaseRef, normalizeHostedReviewHeadRef } from './hosted-review-refs'
import type { HostedReviewSummary, CreateHostedReviewResult } from './hosted-review-contracts'

export function isBitbucketDraftCreation(input: unknown): boolean {
  return (
    typeof input === 'object' &&
    input !== null &&
    'provider' in input &&
    input.provider === 'bitbucket' &&
    'draft' in input &&
    input.draft === true
  )
}

export function rejectUnconfirmedBitbucketDraftResult<
  T extends { ok: boolean; code?: string; existingReview?: HostedReviewSummary }
>(
  input: unknown,
  result: T,
  t: CopyTranslate = englishTranslate
): T | Extract<CreateHostedReviewResult, { ok: false }> {
  if (isBitbucketDraftCreation(input) && !result.ok && result.existingReview?.url) {
    const identity = result.existingReview.bitbucketDraftIdentity
    if (
      result.code === 'already_exists' &&
      result.existingReview.state === 'draft' &&
      identity?.repository &&
      typeof input === 'object' &&
      input !== null &&
      'head' in input &&
      typeof input.head === 'string' &&
      identity.head === normalizeHostedReviewHeadRef(input.head) &&
      'base' in input &&
      typeof input.base === 'string' &&
      identity.base === normalizeHostedReviewBaseRef(input.base)
    ) {
      return result
    }
    return {
      ok: false,
      code: 'validation',
      candidateReview: { number: result.existingReview.number, url: result.existingReview.url },
      error: t(
        'sourceControl.bitbucketDraftExistingUnconfirmed',
        'A pull request already exists, but Orca could not verify that it is the requested draft. Check {{url}} before trying again.',
        { url: result.existingReview.url }
      )
    }
  }
  return result
}

export function relayedBitbucketDraftCreationError(t: CopyTranslate = englishTranslate): string {
  return t(
    'sourceControl.bitbucketDraftRelayUnavailable',
    'Draft creation cannot safely reach this WSL host through another computer. Open Orca on that computer or pair directly with the WSL host to create a draft.'
  )
}
