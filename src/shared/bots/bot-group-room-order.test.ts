import { describe, expect, it } from 'vitest'
import { botGroupRoomTimeline } from './bot-group-room-order'
import type { BotGroupMessage, BotGroupPostedReply, BotGroupTurn } from './bot-group-schema'

const SESSION = 'bot-group-member-scout'

function turn(operationId: string, extra: Partial<BotGroupTurn> = {}): BotGroupTurn {
  return {
    operationId,
    botId: 'bot-0',
    botName: 'Scout',
    avatar: null,
    agent: 'claude',
    sessionId: SESSION,
    ...extra
  }
}

type Room = { threadId?: string }
type Draft = Pick<BotGroupMessage, 'id'> & Partial<BotGroupMessage>

/** Lines stored in this order: sequence by place, as the store appends them. */
function stored({ threadId }: Room, drafts: readonly Draft[]): BotGroupMessage[] {
  return drafts.map((draft, index) => ({
    groupId: 'room-1',
    ...(threadId ? { threadId } : {}),
    sequence: index + 1,
    author: { kind: 'owner' },
    text: draft.id,
    createdAt: index + 1,
    turns: [turn(draft.id)],
    ...draft
  }))
}

const post = (id: string): Draft => ({ id })
const OLD = 'post1'
const wokenId = (n: number) => `woken:${SESSION}:t${n}`
const woken = (n: number, continuedBy?: string): Draft => ({
  id: wokenId(n),
  author: { kind: 'bot', id: 'bot-0', name: 'Scout' },
  rootRequestId: OLD,
  rootSequence: 1,
  turns: [turn(wokenId(n), { reply: `reply ${n}`, ...(continuedBy ? { continuedBy } : {}) })]
})
const handoff = (fromOperation: string, botId: string, operationId: string): Draft => ({
  id: `handoff:${fromOperation}:${botId}`,
  author: { kind: 'bot', id: 'bot-0', name: 'Scout' },
  rootRequestId: OLD,
  rootSequence: 1,
  mentioned: true,
  turns: [turn(operationId, { botId })]
})

type Place = 'last' | 'more' | 'page'
type Replies = 'one' | 'two' | 'mention' | 'chain'

/** One case of the table: its lines in stored order, and the ids in the order the room reads. */
function tableCase(place: Place, replies: Replies, steer: boolean) {
  const before = [
    post(OLD),
    ...(place === 'last' ? [] : ['post2', 'post3', 'post4', 'post5'].map(post))
  ]
  const steerPost = { ...post('steer'), turns: [turn('steer', { reply: 'steer reply' })] }
  const last = replies === 'two' ? 2 : 1
  const followers =
    replies === 'mention' || replies === 'chain'
      ? [
          handoff(wokenId(last), 'bot-1', 'op-bob'),
          ...(replies === 'chain' ? [handoff('op-bob', 'bot-2', 'op-carol')] : [])
        ]
      : []
  const first = replies === 'two' ? [woken(1)] : []
  const lastLine = woken(last, steer ? 'steer' : undefined)
  const storedOrder = [...before, ...first, ...(steer ? [steerPost] : []), lastLine, ...followers]
  const readOrder = [...before, ...first, lastLine, ...followers, ...(steer ? [steerPost] : [])]
  return { storedOrder, readOrder: readOrder.map(({ id }) => id) }
}

const PLACES: Place[] = ['last', 'more', 'page']
const REPLIES: Replies[] = ['one', 'two', 'mention', 'chain']
const TABLE = PLACES.flatMap((place, p) =>
  REPLIES.flatMap((replies, r) =>
    [false, true].map((steer, s) => ({ row: p * 8 + r * 2 + s + 1, place, replies, steer }))
  )
)
const ROOMS: [string, Room][] = [
  ['room body', {}],
  ['thread', { threadId: 'thread-1' }]
]
const ids = (rows: readonly { id: string }[]) => rows.map(({ id }) => id)
/** The latest page: from post3 on, so the old request sits on an earlier page. */
const latestPage = (messages: readonly BotGroupMessage[]) =>
  messages.filter(({ sequence }) => sequence >= 3)

describe.each(ROOMS)('woken reply order in the %s', (_name, room) => {
  it.each(TABLE)('row $row: $place, $replies, steered $steer', ({ place, replies, steer }) => {
    const { storedOrder, readOrder } = tableCase(place, replies, steer)
    const messages = stored(room, storedOrder)
    const loaded = place === 'page' ? latestPage(messages) : messages
    const expected = readOrder.filter((id) => loaded.some((line) => line.id === id))
    const timeline = botGroupRoomTimeline(loaded)
    expect(ids(timeline)).toEqual(expected)
    // Read again, and merged with the earlier page, the room reads the same: every line once.
    expect(ids(botGroupRoomTimeline(loaded))).toEqual(expected)
    if (place === 'page') {
      expect(ids(botGroupRoomTimeline(messages))).toEqual(readOrder)
    }
    // The stored root stays, for Stop and @Name.
    expect(timeline.find(({ id }) => id === wokenId(1))).toMatchObject({
      rootRequestId: OLD,
      rootSequence: 1
    })
  })

  const mailReply = (after: number): BotGroupPostedReply => ({
    order: { after, reply: 1 },
    turn: turn('op-mail', { botId: 'bot-1', botName: 'Bob', reply: 'report reply' })
  })
  const fivePosts = ['post1', 'post2', 'post3', 'post4', 'post5'].map(post)

  it('R1: reads the same again after a restart, each line once', () => {
    const { storedOrder, readOrder } = tableCase('more', 'chain', true)
    const first = botGroupRoomTimeline(stored(room, storedOrder))
    const restarted = botGroupRoomTimeline(stored(room, storedOrder).map((line) => ({ ...line })))
    expect(ids(first)).toEqual(readOrder)
    expect(ids(restarted)).toEqual(readOrder)
    expect(new Set(ids(first)).size).toBe(storedOrder.length)
  })

  it('R2: a report reply finished before the woken reply stays before it', () => {
    const messages = stored(room, [...fivePosts, woken(1)])
    expect(ids(botGroupRoomTimeline(messages, [mailReply(5)]))).toEqual([
      'post1',
      'post2',
      'post3',
      'post4',
      'post5',
      'reply:op-mail',
      wokenId(1)
    ])
  })

  it('R3: a report reply finished after the woken reply follows it', () => {
    const messages = stored(room, [...fivePosts, woken(1)])
    expect(ids(botGroupRoomTimeline(messages, [mailReply(6)]))).toEqual([
      'post1',
      'post2',
      'post3',
      'post4',
      'post5',
      wokenId(1),
      'reply:op-mail'
    ])
  })

  it('R3: a report reply keeps its own hand-offs after it', () => {
    const messages = stored(room, [
      ...fivePosts,
      woken(1),
      { ...handoff('op-mail', 'bot-2', 'op-carol'), rootRequestId: 'post2', rootSequence: 2 }
    ])
    expect(ids(botGroupRoomTimeline(messages, [mailReply(6)])).slice(5)).toEqual([
      wokenId(1),
      'reply:op-mail',
      'handoff:op-mail:bot-2'
    ])
  })

  it('R4: a person post after the woken reply follows it', () => {
    const messages = stored(room, [...fivePosts, woken(1), post('post6')])
    expect(ids(botGroupRoomTimeline(messages)).slice(4)).toEqual(['post5', wokenId(1), 'post6'])
  })

  it('R5: a steering post on an earlier page keeps the line once, where the whole room has it', () => {
    const messages = stored(room, [
      ...fivePosts,
      post('steer'),
      post('post6'),
      post('post7'),
      woken(1, 'steer')
    ])
    const whole = [
      'post1',
      'post2',
      'post3',
      'post4',
      'post5',
      wokenId(1),
      'steer',
      'post6',
      'post7'
    ]
    expect(ids(botGroupRoomTimeline(messages))).toEqual(whole)
    const page = messages.filter(({ sequence }) => sequence >= 7)
    expect(ids(botGroupRoomTimeline(page))).toEqual([wokenId(1), 'post6', 'post7'])
  })

  it('R6: a latest page with only the woken line keeps it last as earlier pages load', () => {
    const messages = stored(room, [...fivePosts, woken(1)])
    expect(ids(botGroupRoomTimeline(messages.slice(5)))).toEqual([wokenId(1)])
    expect(ids(botGroupRoomTimeline(latestPage(messages)))).toEqual([
      'post3',
      'post4',
      'post5',
      wokenId(1)
    ])
    expect(ids(botGroupRoomTimeline(messages)).at(-1)).toBe(wokenId(1))
  })
})

it('keeps peer mail and ordinary continuations under their request', () => {
  const messages = stored({}, [
    post('post1'),
    post('post2'),
    { id: 'mail-1', rootRequestId: 'post1', rootSequence: 1 },
    { id: 'handoff:post1:bot-1', rootRequestId: 'post1', rootSequence: 1 }
  ])
  expect(ids(botGroupRoomTimeline(messages))).toEqual([
    'post1',
    'mail-1',
    'handoff:post1:bot-1',
    'post2'
  ])
})
