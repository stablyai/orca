import { expect, it } from 'vitest'
import { groupReplyAlreadyPublished } from './bot-group-reply-dedupe'

const reply = { operationId: 'op-2', itemId: 'turn-item-1' }

it('sees a completion already quoted under another operation', () => {
  expect(
    groupReplyAlreadyPublished(
      [{ turns: [{ operationId: 'op-1', reply: 'final report', replyItemId: 'turn-item-1' }] }],
      reply
    )
  ).toBe(true)
})

it('ignores the same operation, another turn item, and an unpublished turn', () => {
  expect(
    groupReplyAlreadyPublished(
      [{ turns: [{ operationId: 'op-2', reply: 'final report', replyItemId: 'turn-item-1' }] }],
      reply
    )
  ).toBe(false)
  expect(
    groupReplyAlreadyPublished(
      [{ turns: [{ operationId: 'op-1', reply: 'final report', replyItemId: 'turn-item-2' }] }],
      reply
    )
  ).toBe(false)
  expect(
    groupReplyAlreadyPublished(
      [{ turns: [{ operationId: 'op-1', reply: null, replyItemId: 'turn-item-1' }] }],
      reply
    )
  ).toBe(false)
})
