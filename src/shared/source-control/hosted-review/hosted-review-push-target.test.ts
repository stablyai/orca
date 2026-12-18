import { describe, expect, it } from 'vitest'
import { hasUsableHostedReviewPushTarget } from './hosted-review-push-target'

describe('hasUsableHostedReviewPushTarget', () => {
  it('accepts a linked review whose tracked remote branch was deleted', () => {
    expect(
      hasUsableHostedReviewPushTarget({
        upstreamStatus: {
          hasUpstream: false,
          upstreamName: 'origin/feat',
          ahead: 0,
          behind: 0,
          hasConfiguredPushTarget: true
        },
        hasResolvableHostedReviewPushTargetLink: true,
        branchName: 'feat'
      })
    ).toBe(true)
  })
})
