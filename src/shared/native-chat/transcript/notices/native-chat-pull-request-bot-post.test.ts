import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../agent-session/journal/agent-session-journal-item-key'
import { parsePullRequestBotPost } from './native-chat-pull-request-bot-post'

it.each([
  { kind: 'comment', fragment: 'issuecomment-123' },
  { kind: 'review', fragment: 'pullrequestreview-123' },
  { kind: 'inline comment', fragment: 'discussion_r123' }
])('links a $kind only to the identified PR and post type', ({ kind, fragment }) => {
  const itemId = agentJournalItemKey({
    provider: 'orca',
    clientMessageId: 'pr-review:github.com/example/orca#12:comment-id'
  })
  const href = `https://github.com/example/orca/pull/12#${fragment}`
  const text = `New ${kind} by review-bot[bot] on orca#12.\n${href}`
  expect(parsePullRequestBotPost(text, itemId)).toEqual({
    kind,
    author: 'review-bot[bot]',
    pr: 'orca#12',
    href
  })
  expect(parsePullRequestBotPost(text.replace('github.com/', 'example.com/'), itemId)).toBeNull()
  expect(parsePullRequestBotPost(text.replace('/pull/12', '/pull/13'), itemId)).toBeNull()
  expect(parsePullRequestBotPost(text.replace(fragment, 'conversation'), itemId)).toBeNull()
  expect(parsePullRequestBotPost(text.replace(`#${fragment}`, ''), itemId)).toBeNull()
})
