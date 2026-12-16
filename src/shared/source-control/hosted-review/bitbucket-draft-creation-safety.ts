import { englishTranslate, type CopyTranslate } from '../../i18n/english-translate'
import type { CreateHostedReviewResult } from './hosted-review-contracts'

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
  T extends { ok: boolean; code?: string; existingReview?: { url: string; state?: string } }
>(
  input: unknown,
  result: T,
  t: CopyTranslate = englishTranslate
): T | Extract<CreateHostedReviewResult, { ok: false }> {
  if (isBitbucketDraftCreation(input) && !result.ok && result.existingReview?.url) {
    if (result.code === 'already_exists' && result.existingReview.state === 'draft') {
      return result
    }
    return {
      ok: false,
      code: 'validation',
      error: t(
        'sourceControl.bitbucketDraftExistingUnconfirmed',
        'A pull request already exists, but its draft state was not confirmed. Check {{url}} before trying again.',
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
