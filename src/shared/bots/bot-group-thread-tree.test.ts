import { describe, expect, it } from 'vitest'
import type { BotGroupMessage, BotGroupTurn } from './bot-group-schema'
import { buildBotGroupThreadForest, type BotGroupThreadNode } from './bot-group-thread-tree'

function turn(operationId: string): BotGroupTurn {
  return {
    operationId,
    botId: operationId,
    botName: operationId,
    avatar: null,
    agent: 'claude',
    sessionId: operationId
  }
}

function post(
  id: string,
  sequence: number,
  fields: Partial<BotGroupMessage> = {}
): BotGroupMessage {
  return {
    id,
    sequence,
    groupId: 'room',
    createdAt: sequence,
    text: id,
    author: { kind: 'owner' },
    turns: [],
    ...fields
  }
}

type Shape = [string, ...Shape[]]

function shape(nodes: readonly BotGroupThreadNode[]): Shape[] {
  return nodes.map((node) => [node.id, ...shape(node.children)])
}

describe('building a group thread forest', () => {
  it('keeps explicit replies under a turn promoted to a report', () => {
    const answer = turn('op')
    const source = post('source', 1)
    const child = post('child', 2, {
      displayPlacement: { kind: 'attach', messageId: 'source', operationId: 'op' }
    })
    const report = post('report:op', 3, {
      reportOperationId: 'op',
      reportSourceMessageId: source.id,
      turns: [answer]
    })
    expect(shape(buildBotGroupThreadForest([source, child, report]))).toEqual([
      ['source'],
      ['report:op', ['turn:op', ['child']]]
    ])
  })

  it('keeps legacy replies on their handoff turn or causal post and keeps roots in post order', () => {
    const forest = buildBotGroupThreadForest([
      post('update', 5, { rootRequestId: 'first', rootSequence: 1 }),
      post('handoff:op:b', 4, { rootRequestId: 'first', rootSequence: 1 }),
      post('second', 2, { turns: [turn('op')] }),
      post('first', 1)
    ])

    expect(shape(forest)).toEqual([
      ['first', ['update']],
      ['second', ['turn:op', ['handoff:op:b']]]
    ])
  })

  it('places a message reply and a second-turn reply at different depths', () => {
    const forest = buildBotGroupThreadForest([
      post('shared', 1, { turns: [turn('opA'), turn('opB')] }),
      post('second-turn', 2, {
        displayPlacement: { kind: 'attach', messageId: 'shared', operationId: 'opB' }
      }),
      post('message', 3, { displayPlacement: { kind: 'attach', messageId: 'shared' } })
    ])
    expect(shape(forest)).toEqual([
      ['shared', ['turn:opA'], ['turn:opB', ['second-turn']], ['message']]
    ])
    expect(forest[0]).toMatchObject({
      descendantCount: 4,
      children: [
        { depth: 1, visualDepth: 1, descendantCount: 0 },
        { depth: 1, descendantCount: 1, children: [{ depth: 2, visualDepth: 2 }] },
        { depth: 1 }
      ]
    })
  })

  it('carries display descendants through a move and an explicit split from their causal root', () => {
    const original = post('a', 1)
    const other = post('b', 2)
    const moved = post('moved', 3, { rootRequestId: 'a', rootSequence: 1 })
    const child = post('child', 4, { displayPlacement: { kind: 'attach', messageId: 'moved' } })
    const forum = (message: BotGroupMessage) =>
      buildBotGroupThreadForest([original, other, message, child])

    expect(shape(forum(moved))).toEqual([['a', ['moved', ['child']]], ['b']])
    expect(
      shape(forum({ ...moved, displayPlacement: { kind: 'attach', messageId: 'b' } }))
    ).toEqual([['a'], ['b', ['moved', ['child']]]])
    expect(shape(forum({ ...moved, displayPlacement: { kind: 'root' } }))).toEqual([
      ['a'],
      ['b'],
      ['moved', ['child']]
    ])
  })

  it('groups off-page parents and restores the exact turn when the earlier page is loaded', () => {
    const entry = post('new topic', 42)
    const legacy = post('legacy', 43, { rootRequestId: 'off-page', rootSequence: 1 })
    const explicit = post('turn reply', 44, {
      displayPlacement: { kind: 'attach', messageId: 'off-page', operationId: 'opB' }
    })
    const page = [entry, legacy, explicit]
    expect(buildBotGroupThreadForest(page)[0]).toMatchObject({
      kind: 'missing-parent',
      messageId: 'off-page',
      sequence: 1,
      descendantCount: 2,
      children: [{ id: 'legacy' }, { id: 'turn reply' }]
    })
    expect(
      shape(
        buildBotGroupThreadForest([
          post('off-page', 1, { turns: [turn('opA'), turn('opB')] }),
          ...page
        ])
      )
    ).toEqual([['off-page', ['turn:opA'], ['turn:opB', ['turn reply']], ['legacy']], ['new topic']])
  })

  it('keeps a posted answer available when its originating message is off-page and avoids a duplicate when it loads', () => {
    const child = post('follow-up', 8, {
      displayPlacement: { kind: 'attach', messageId: 'earlier', operationId: 'opB' }
    })
    const replies = [
      {
        order: { after: 7, reply: 1 },
        turn: { ...turn('opB'), reply: 'Ready' }
      }
    ]
    const unrelated = { order: { after: 7, reply: 2 }, turn: { ...turn('other'), reply: 'Older' } }
    const forest = buildBotGroupThreadForest([child], [...replies, unrelated])
    expect(forest).toHaveLength(1)
    expect(forest[0]).toMatchObject({
      kind: 'missing-parent',
      messageId: 'earlier',
      children: [{ kind: 'turn', turn: { reply: 'Ready' }, children: [{ id: 'follow-up' }] }]
    })
    expect(
      shape(
        buildBotGroupThreadForest([post('earlier', 1, { turns: [turn('opB')] }), child], replies)
      )
    ).toEqual([['earlier', ['turn:opB', ['follow-up']]]])
  })

  it('places off-page answers after their visible anchor in reply order', () => {
    expect(
      shape(
        buildBotGroupThreadForest(
          [post('earlier', 79), post('anchor', 80), post('later', 81)],
          [
            { order: { after: 80, reply: 2 }, turn: turn('second') },
            { order: { after: 80, reply: 1 }, turn: turn('first') }
          ]
        )
      )
    ).toEqual([
      ['earlier'],
      ['anchor'],
      ['reply:first', ['turn:first']],
      ['reply:second', ['turn:second']],
      ['later']
    ])
  })

  it('keeps a handoff under its posted turn even when their source and anchor are off-page', () => {
    const handoff = post('handoff:source-op:scout', 81, {
      rootRequestId: 'base',
      rootSequence: 1
    })
    const reply = { order: { after: 79, reply: 1 }, turn: turn('source-op') }
    expect(shape(buildBotGroupThreadForest([post('anchor', 80), handoff], [reply]))).toEqual([
      ['reply:source-op', ['turn:source-op', [handoff.id]]],
      ['anchor']
    ])
  })

  it('breaks cycles at the earliest post and caps visual indentation without dropping descendants', () => {
    const forest = buildBotGroupThreadForest(
      [
        post('a', 1, { displayPlacement: { kind: 'attach', messageId: 'c' } }),
        post('b', 2, { rootRequestId: 'a', rootSequence: 1 }),
        post('c', 3, { displayPlacement: { kind: 'attach', messageId: 'b' } }),
        post('self', 4, { displayPlacement: { kind: 'attach', messageId: 'self' } })
      ],
      [],
      { maxVisualDepth: 1 }
    )
    expect(shape(forest)).toEqual([['a', ['b', ['c']]], ['self']])
    expect(forest[0]).toMatchObject({
      descendantCount: 2,
      depth: 0,
      visualDepth: 0,
      children: [{ depth: 1, visualDepth: 1, children: [{ depth: 2, visualDepth: 1 }] }]
    })
  })
})
