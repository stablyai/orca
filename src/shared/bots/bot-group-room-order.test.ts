import { expect, it } from 'vitest'
import { botGroupRoomTimeline } from './bot-group-room-order'
import type { BotGroupMessage, BotGroupPostedReply } from './bot-group-schema'

const line = (
  id: string,
  sequence: number,
  parentOperationIds?: string[],
  endedAt?: number
): BotGroupMessage => ({
  id,
  groupId: 'room',
  sequence,
  createdAt: sequence,
  text: id,
  author: parentOperationIds ? { kind: 'bot', id: 'scout', name: 'Scout' } : { kind: 'owner' },
  ...(parentOperationIds ? { rootRequestId: 'post', rootSequence: 1, parentOperationIds } : {}),
  turns: parentOperationIds ? [{ ...turn(id), endedAt }] : []
})
const turn = (operationId: string) => ({
  operationId,
  botId: 'scout',
  botName: 'Scout',
  avatar: null,
  agent: 'claude' as const,
  sessionId: 'bot-group-member-scout',
  reply: `Reply of ${operationId}`
})
const posted = (operationId: string, after: number, reply: number): BotGroupPostedReply => ({
  order: { after, reply },
  turn: turn(operationId)
})
const shown = (messages: BotGroupMessage[], replies: BotGroupPostedReply[]) =>
  botGroupRoomTimeline(messages, replies).flatMap((row) =>
    row.turns.length ? row.turns.map(({ operationId }) => operationId) : [row.id]
  )

it('keeps an answer that ended before the turn that asked for it above that reply', () => {
  const messages = [
    line('post', 1),
    line('asks', 2, ['earlier'], 20),
    line('early-answer', 3, ['asks'], 10),
    line('early-posted', 4, ['asks'], 15),
    line('late-answer', 5, ['asks'], 30),
    line('later-post', 6)
  ]
  const replies = [posted('early-posted', 6, 15), posted('asks', 6, 20)]
  expect(shown(messages, replies)).toEqual([
    'post',
    'asks',
    'early-answer',
    'early-posted',
    'later-post',
    'early-posted',
    'asks',
    'late-answer'
  ])
})

it('keeps what an early answer started below the reply that asked for it', () => {
  const messages = [
    line('post', 1),
    line('asks', 2, ['earlier'], 20),
    line('early-answer', 3, ['asks'], 10),
    line('handed-on', 4, ['early-answer'], 30),
    line('still-running', 5, ['early-answer']),
    line('later-post', 6)
  ]
  expect(shown(messages, [posted('asks', 6, 20)])).toEqual([
    'post',
    'asks',
    'early-answer',
    'later-post',
    'asks',
    'handed-on',
    'still-running'
  ])
  // The answer to a turn that is itself the answer to a posted reply never rises above that reply.
  const nested = [
    line('post', 1),
    line('report', 2, ['earlier'], 10),
    line('later-post', 3),
    line('read', 4, ['report'], 40),
    line('answer', 5, ['read'], 30)
  ]
  expect(shown(nested, [posted('report', 3, 10), posted('read', 5, 40)])).toEqual([
    'post',
    'report',
    'later-post',
    'report',
    'read',
    'answer',
    'read'
  ])
})

it('keeps the order of hand-offs saved without a link to their turn', () => {
  const saved = (id: string, sequence: number) => {
    const { parentOperationIds: _link, ...message } = line(id, sequence, [])
    return message
  }
  const messages = [
    line('post', 1),
    line('later-post', 2),
    { ...saved('handoff:report:writer', 3), turns: [turn('writer')] },
    { ...saved('handoff:writer:scout', 4), turns: [turn('scout')] }
  ]
  expect(shown(messages, [posted('report', 2, 10)])).toEqual([
    'post',
    'scout',
    'later-post',
    'report',
    'writer'
  ])
})
