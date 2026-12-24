import { expect, it } from 'vitest'
import { botGroupRoomTimeline } from './bot-group-room-order'
import type { BotGroupMessage, BotGroupPostedReply } from './bot-group-schema'

const line = (
  id: string,
  sequence: number,
  parentOperationIds?: string[],
  rootRequestId = 'post'
): BotGroupMessage => ({
  id,
  groupId: 'room',
  sequence,
  createdAt: sequence,
  text: id,
  author: parentOperationIds ? { kind: 'bot', id: 'scout', name: 'Scout' } : { kind: 'owner' },
  ...(parentOperationIds ? { rootRequestId, rootSequence: 1, parentOperationIds } : {}),
  turns: parentOperationIds ? [turn(id)] : []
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

it('keeps an answer that ended first below the longer turn that asked for it', () => {
  const messages = [
    line('post', 1),
    line('asks', 2, ['earlier']),
    line('asked', 3, ['asks']),
    line('answer', 4, ['asked', 'elsewhere']),
    line('later-post', 5)
  ]
  const replies = [posted('answer', 4, 10), posted('asks', 5, 20)]
  expect(shown(messages, replies)).toEqual([
    'post',
    'asks',
    'later-post',
    'asks',
    'asked',
    'answer'
  ])
  // A page can start after the line of the turn that asked.
  expect(shown(messages.slice(2, 4), [posted('asks', 4, 20)])).toEqual(['asks', 'asked', 'answer'])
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
