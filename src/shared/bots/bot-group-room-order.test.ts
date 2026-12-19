import { describe, expect, it } from 'vitest'
import type { BotGroupMessage, BotGroupTurn } from './bot-group-schema'
import { botGroupRoomTimeline } from './bot-group-room-order'

function makeTurn(overrides: Partial<BotGroupTurn> & { operationId: string }): BotGroupTurn {
  return {
    botId: 'bot-2',
    botName: 'Writer',
    avatar: null,
    agent: 'claude',
    sessionId: 'bot-group-member-writer',
    ...overrides
  }
}

function makeOwnerPost(id: string, sequence: number, turns: BotGroupTurn[] = []): BotGroupMessage {
  return {
    id,
    groupId: 'group-1',
    sequence,
    author: { kind: 'owner' },
    text: `Owner message ${sequence}`,
    createdAt: sequence * 10,
    turns
  }
}

function makeHandoff(
  id: string,
  sequence: number,
  rootRequestId: string,
  rootSequence: number,
  turn: BotGroupTurn
): BotGroupMessage {
  return {
    id,
    groupId: 'group-1',
    sequence,
    author: { kind: 'bot', id: 'bot-1', name: 'Scout' },
    text: 'Scout asked Writer',
    createdAt: sequence * 10,
    rootRequestId,
    rootSequence,
    requester: { id: 'bot-1', name: 'Scout' },
    mentioned: true,
    turns: [turn]
  }
}

describe('botGroupRoomTimeline', () => {
  it('keeps a completed handoff reply in stored order after newer owner posts', () => {
    const messages: BotGroupMessage[] = [
      makeOwnerPost('post-1', 1, [
        makeTurn({
          operationId: 'op-1',
          botId: 'bot-1',
          botName: 'Scout',
          sessionId: 'bot-group-member-scout',
          reply: '@Writer please finish'
        })
      ]),
      makeOwnerPost('post-2', 2),
      makeOwnerPost('post-3', 3),
      makeHandoff(
        'handoff:op-1:bot-2',
        4,
        'post-1',
        1,
        makeTurn({ operationId: 'op-4', reply: 'Finished the handoff' })
      )
    ]

    expect(botGroupRoomTimeline(messages).map((row) => row.id)).toEqual([
      'post-1',
      'post-2',
      'post-3',
      'handoff:op-1:bot-2'
    ])
  })

  it('keeps an in-progress handoff grouped under its original owner post', () => {
    const messages: BotGroupMessage[] = [
      makeOwnerPost('post-1', 1),
      makeOwnerPost('post-2', 2),
      makeHandoff('handoff:op-1:bot-2', 3, 'post-1', 1, makeTurn({ operationId: 'op-3' }))
    ]

    expect(botGroupRoomTimeline(messages).map((row) => row.id)).toEqual([
      'post-1',
      'handoff:op-1:bot-2',
      'post-2'
    ])
  })

  it('keeps a completed sibling handoff visible when another handoff from the same detached reply is still running', () => {
    const messages: BotGroupMessage[] = [
      makeOwnerPost('post-1', 1),
      {
        id: 'mail:report',
        groupId: 'group-1',
        sequence: 2,
        author: { kind: 'bot', id: 'bot-1', name: 'Scout' },
        text: 'Worker done',
        createdAt: 20,
        rootRequestId: 'post-1',
        rootSequence: 1,
        mailFollowUp: true,
        turns: [
          makeTurn({
            operationId: 'op-report',
            botId: 'bot-1',
            botName: 'Scout',
            sessionId: 'bot-group-member-scout',
            mailbox: true,
            reply: '@Writer @Editor finish'
          })
        ]
      },
      makeOwnerPost('post-2', 3),
      makeHandoff(
        'handoff:op-report:bot-2',
        4,
        'post-1',
        1,
        makeTurn({ operationId: 'op-4', reply: 'Writer finished' })
      ),
      makeHandoff(
        'handoff:op-report:bot-3',
        5,
        'post-1',
        1,
        makeTurn({
          operationId: 'op-5',
          botId: 'bot-3',
          botName: 'Editor',
          sessionId: 'bot-group-member-editor'
        })
      )
    ]

    const replies = [
      {
        order: { after: 2, reply: 25 },
        turn: makeTurn({
          operationId: 'op-report',
          botId: 'bot-1',
          botName: 'Scout',
          sessionId: 'bot-group-member-scout',
          mailbox: true,
          reply: '@Writer @Editor finish'
        })
      }
    ]

    expect(botGroupRoomTimeline(messages, replies).map((row) => row.id)).toEqual([
      'post-1',
      'mail:report',
      'reply:op-report',
      'handoff:op-report:bot-3',
      'post-2',
      'handoff:op-report:bot-2'
    ])
  })
})
