import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../agent-session/journal/agent-session-journal-item-key'
import {
  parsePullRequestReviewItemId,
  pullRequestReviewClientMessageId,
  type PullRequestReviewIdentity
} from './native-chat-pull-request-review'

it('reads back every field a client redraws a review line from, bots included', () => {
  const review: PullRequestReviewIdentity = {
    forgeHost: 'github.com',
    owner: 'acme',
    repo: 'shop',
    number: 12,
    reviewId: 6201292031,
    verdict: 'changes_requested',
    reviewer: 'coderabbitai[bot]',
    comments: 6
  }
  const itemId = agentJournalItemKey({
    provider: 'orca',
    clientMessageId: pullRequestReviewClientMessageId(review)
  })
  expect(parsePullRequestReviewItemId(itemId)).toEqual(review)
})
