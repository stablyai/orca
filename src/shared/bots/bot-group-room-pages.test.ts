// A room page reads in the whole room's order, kept to its own lines, wherever it starts.
import { describe, expect, it } from 'vitest'
import { botGroupRoomOrder, botGroupRoomTimeline } from './bot-group-room-order'
import type { BotGroupMessage, BotGroupTurn } from './bot-group-schema'

const SESSION = 'bot-group-member-scout'
const START = 1_700_000_000_000
type Draft = Pick<BotGroupMessage, 'id'> & Partial<BotGroupMessage>

/** An operation id as the host mints it, `second` seconds into the room. */
const minted = (second: number, tail = 'a') => `${START + second * 1000}-${tail.repeat(32)}`
const turn = (operationId: string, extra: Partial<BotGroupTurn> = {}): BotGroupTurn => ({
  operationId,
  botId: 'bot-0',
  botName: 'Scout',
  avatar: null,
  agent: 'claude',
  sessionId: SESSION,
  ...extra
})

/** Lines stored a second apart in this order, from second 1 and sequence 1. */
const stored = (drafts: readonly Draft[]): BotGroupMessage[] =>
  drafts.map((draft, index) => ({
    groupId: 'room-1',
    sequence: index + 1,
    author: { kind: 'bot', id: 'bot-0', name: 'Scout' },
    text: draft.id,
    createdAt: START + (index + 1) * 1000,
    turns: [turn(`op:${draft.id}`)],
    ...draft
  }))

const post = (id: string, second = 0): Draft => ({
  id,
  author: { kind: 'owner' },
  turns: [turn(second ? minted(second) : id)]
})
const under = (root: number) => ({ rootRequestId: `post${root}`, rootSequence: root })
const mail = (root: number, id = `mail${root}`): Draft => ({ id, ...under(root) })
const woken = (name: string, root: number, continuedBy?: string): Draft => ({
  id: `woken:${name}`,
  ...under(root),
  turns: [turn(`woken:${name}`, { reply: name, ...(continuedBy ? { continuedBy } : {}) })]
})
const handoff = (from: string, root: number, operationId = `op:${from}`): Draft => ({
  id: `handoff:${from}:bot-1`,
  ...under(root),
  turns: [turn(operationId)]
})
const ids = (rows: readonly { id: string }[]) => rows.map(({ id }) => id)

type PageCase = { name: string; lines: Draft[]; from: number; whole: string[] }
const PAGES: PageCase[] = [
  {
    name: 'M1: a hand-off of an earlier woken line reads after mail of an earlier post',
    lines: [
      post('post1'),
      post('post2'),
      post('post3'),
      woken('a', 1),
      mail(3),
      handoff('woken:a', 1),
      post('post7')
    ],
    from: 5,
    whole: ['post1', 'post2', 'post3', 'mail3', 'woken:a', 'handoff:woken:a:bot-1', 'post7']
  },
  {
    name: 'M1b: and after mail of the request the woken turn served',
    lines: [
      post('post1'),
      post('post2'),
      post('post3'),
      woken('a', 1),
      handoff('woken:a', 1),
      mail(1),
      post('post7')
    ],
    from: 5,
    whole: ['post1', 'mail1', 'post2', 'post3', 'woken:a', 'handoff:woken:a:bot-1', 'post7']
  },
  {
    name: 'M1: but before mail of the post stored just after that woken line',
    lines: [post('post1'), woken('a', 1), post('post3'), mail(3), handoff('woken:a', 1)],
    from: 4,
    whole: ['post1', 'woken:a', 'handoff:woken:a:bot-1', 'post3', 'mail3']
  },
  {
    name: 'M2: a woken line steered into on an earlier page reads before mail of a later post',
    lines: [
      post('post1'),
      post('post2', 2),
      post('post3'),
      mail(3),
      woken('a', 1, minted(2)),
      post('post6')
    ],
    from: 4,
    whole: ['post1', 'woken:a', 'post2', 'post3', 'mail3', 'post6']
  },
  {
    name: 'M2: but after a hand-off of a post older than the steer',
    lines: [
      post('post1'),
      post('post2', 2),
      post('post3', 3),
      handoff(minted(2), 2),
      woken('a', 1, minted(3)),
      post('post6')
    ],
    from: 4,
    whole: ['post1', 'post2', `handoff:${minted(2)}:bot-1`, 'woken:a', 'post3', 'post6']
  },
  {
    name: 'M2: and after mail of the request it served, before a hand-off of the steering post',
    lines: [
      post('post1'),
      post('post2', 2),
      handoff(minted(2), 2),
      woken('a', 1, minted(2)),
      mail(1),
      post('post6')
    ],
    from: 3,
    whole: ['post1', 'mail1', 'woken:a', 'post2', `handoff:${minted(2)}:bot-1`, 'post6']
  },
  {
    name: 'T1: two woken lines read in the order of the earlier posts that steered into them',
    lines: [
      post('post1'),
      post('post2', 2),
      post('post3', 3),
      woken('b', 1, minted(3)),
      woken('a', 1, minted(2)),
      post('post6')
    ],
    from: 4,
    whole: ['post1', 'woken:a', 'post2', 'woken:b', 'post3', 'post6']
  },
  {
    name: 'T1: also where they served different requests',
    lines: [
      post('post1'),
      post('post2'),
      post('post3', 3),
      post('post4', 4),
      woken('b', 1, minted(4)),
      woken('a', 2, minted(3)),
      post('post7')
    ],
    from: 5,
    whole: ['post1', 'post2', 'woken:a', 'post3', 'woken:b', 'post4', 'post7']
  },
  {
    name: 'T1: and as stored where one post steered into both',
    lines: [
      post('post1'),
      { ...post('post2'), turns: [turn(minted(2)), turn(minted(2.004))] },
      woken('b', 1, minted(2.004)),
      woken('a', 1, minted(2)),
      post('post5')
    ],
    from: 3,
    whole: ['post1', 'woken:b', 'woken:a', 'post2', 'post5']
  },
  {
    name: 'M3: a woken line stored late reads before the post that came after its turn ended',
    lines: [
      post('post1'),
      post('post2'),
      post('post3'),
      { ...woken('a', 1), createdAt: START + 1500 },
      handoff('woken:a', 1),
      mail(2),
      post('post7')
    ],
    from: 2,
    whole: ['post1', 'woken:a', 'handoff:woken:a:bot-1', 'post2', 'mail2', 'post3', 'post7']
  },
  {
    name: 'M3: but after a post made in the very millisecond its turn ended',
    lines: [post('post1'), post('post2'), { ...woken('a', 1), createdAt: START + 2000 }],
    from: 2,
    whole: ['post1', 'post2', 'woken:a']
  },
  {
    name: 'N1: and never before the request it served, where the clock went back',
    lines: [post('post1'), { ...woken('a', 1), createdAt: START + 500 }, post('post3')],
    from: 2,
    whole: ['post1', 'woken:a', 'post3']
  }
]

it.each(PAGES)('$name', ({ lines, from, whole }) => {
  const messages = stored(lines)
  expect(ids(botGroupRoomTimeline(messages))).toEqual(whole)
  const page = messages.slice(from - 1)
  const kept = whole.filter((id) => page.some((line) => line.id === id))
  expect(ids(botGroupRoomTimeline(page))).toEqual(kept)
})

it('M3: a report reply stands after the post it followed, wherever the woken line reads', () => {
  const late = { ...woken('a', 1), createdAt: START + 1500 }
  const messages = stored([post('post1'), post('post2'), late, post('post4')])
  const reply = (after: number) => ({ order: { after, reply: 1 }, turn: turn('op-mail') })
  const rows = (after: number) => ids(botGroupRoomTimeline(messages, [reply(after)]))
  expect(rows(1)).toEqual(['post1', 'reply:op-mail', 'woken:a', 'post2', 'post4'])
  expect(rows(2)).toEqual(['post1', 'woken:a', 'post2', 'reply:op-mail', 'post4'])
  expect(rows(3)).toEqual(['post1', 'woken:a', 'post2', 'reply:op-mail', 'post4'])
})

it('T4: reads a 20,000-line hand-off chain without overflow', () => {
  const lines = [post('post1'), woken('a', 1), handoff('woken:a', 1, 'op-3')]
  while (lines.length < 19_999) {
    lines.push(handoff(`op-${lines.length}`, 1, `op-${lines.length + 1}`))
  }
  const messages = stored([...lines, post('last')])
  expect(ids(botGroupRoomOrder(messages))).toEqual(ids(messages))
  expect(ids(botGroupRoomOrder(messages.slice(1)))).toEqual(ids(messages).slice(1))
})

describe('T3: at every page boundary of seeded random rooms', () => {
  /** What the room knows of a line: the block it reads in, and where that block's place was set. */
  type Truth = { block: BotGroupMessage[]; at: number; chain: BotGroupMessage[] }

  /** A room built line by line with its reading order beside it, so the order is not derived again
   *  from ids: `blocks` holds each head with its followers. */
  function randomRoom(seed: number) {
    let state = seed
    const under100 = () => {
      state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff
      return (state >> 8) % 100
    }
    const pick = <T>(items: readonly T[]): T => items[under100() % items.length]!
    const messages: BotGroupMessage[] = []
    const blocks: BotGroupMessage[][] = []
    const truth = new Map<BotGroupMessage, Truth>()
    let sequence = 0
    const store = (draft: Draft): BotGroupMessage => {
      const second = messages.length + 1
      // Other rooms take sequences too.
      sequence += 1 + (seed % 2 ? under100() % 3 : 0)
      const turns = [turn(minted(second)), turn(minted(second, 'b'))]
      const [line] = stored([{ createdAt: START + second * 1000, turns, ...draft, sequence }])
      messages.push(line!)
      return line!
    }
    const request = (author: BotGroupMessage['author']) => {
      const line = store({ id: `post${messages.length + 1}`, author })
      const block = [line]
      blocks.push(block)
      truth.set(line, { block, at: line.sequence, chain: [] })
    }
    const follow = (id: string, from: BotGroupMessage) => {
      const rootRequestId = from.rootRequestId ?? from.id
      const line = store({ id, rootRequestId, rootSequence: from.rootSequence ?? from.sequence })
      const isHandoff = id.startsWith('handoff:')
      const root = isHandoff ? from : messages.find((message) => message.id === rootRequestId)!
      const { block, at, chain } = truth.get(root)!
      block.push(line)
      truth.set(line, { block, at, chain: isHandoff ? [...chain, from] : [] })
    }
    const wake = () => {
      const served = pick(messages.filter((line) => !line.rootRequestId))
      const posts = messages.filter(
        (line) => line.author.kind === 'owner' && line.sequence > served.sequence
      )
      // Steered into by one of the posts since, or settled late with some of them already stored.
      const next = under100() < 60 && posts.length ? pick(posts) : undefined
      const steered = next !== undefined && under100() < 50
      const id = `woken:t${messages.length}`
      const line = store({
        id,
        rootRequestId: served.id,
        rootSequence: served.sequence,
        ...(next && !steered ? { createdAt: next.createdAt - 500 } : {}),
        turns: [turn(id, steered ? { continuedBy: pick(next.turns).operationId } : {})]
      })
      const block = [line]
      blocks.splice(next ? blocks.indexOf(truth.get(next)!.block) : blocks.length, 0, block)
      truth.set(line, { block, at: next?.sequence ?? line.sequence, chain: [] })
      if (under100() < 70) {
        follow(`handoff:${id}:bot-1`, line)
      }
    }
    request({ kind: 'owner' })
    while (messages.length < 8 + (seed % 14)) {
      const roll = under100()
      const from = pick(messages)
      const handoffId = `handoff:${from.turns[0]!.operationId}:bot-1`
      if (roll < 30) {
        request({ kind: 'owner' })
      } else if (roll < 35) {
        request({ kind: 'bot', id: 'bot-0', name: 'Scout' })
      } else if (roll < 60) {
        follow(`mail${messages.length + 1}`, pick(messages))
      } else if (roll < 75 && !messages.some(({ id }) => id === handoffId)) {
        follow(handoffId, from)
      } else {
        wake()
      }
    }
    return { messages, whole: blocks.flat(), truth }
  }

  /** Why a page from `first` cannot know the place of a line's block, and the sequence it surely
   *  reads before: it may read either side of a block placed before that. Null when it can know. */
  function unknowable({ block, at, chain }: Truth, first: number): [string, number] | null {
    const head = block[0]!
    if (!head.id.startsWith('woken:') || (head.sequence >= first && at >= first)) {
      return null // A line holds its request's sequence, and a loaded head its own.
    }
    if (head.sequence >= first) {
      return head.turns[0]!.continuedBy === undefined
        ? ['later post earlier', head.sequence] // Nothing here tells that post was there at all.
        : ['steering post earlier', first] // Its operation holds its time; mail holds no post's.
    }
    // A hand-off names the turn before it, so only one whose chain is here names the woken line,
    // and that name holds no sequence. The page reads any other under its request, as before.
    return chain.slice(1).some(({ sequence }) => sequence < first)
      ? ['hand-off before it earlier', first]
      : ['woken line earlier', first]
  }

  it('keeps the order of the whole room, but for the places a page cannot know', () => {
    const excluded = new Set<string>()
    const misplaced: string[] = []
    let compared = 0
    for (let seed = 1; seed <= 300; seed += 1) {
      const { messages, whole, truth } = randomRoom(seed)
      expect(ids(botGroupRoomOrder(messages)), `room ${seed}`).toEqual(ids(whole))
      for (const [from, { sequence: first }] of messages.entries()) {
        const read = botGroupRoomOrder(messages.slice(from))
        const expected = whole.filter((line) => line.sequence >= first)
        const size = messages.length - from
        expect([read.length, new Set(read).size], `room ${seed} from ${from}`).toEqual([size, size])
        const place = new Map(read.map((line, index) => [line, index]))
        const rows = expected.map((line) => {
          const { block, at } = truth.get(line)!
          const [why, before] = unknowable(truth.get(line)!, first) ?? [null, 0]
          return { line, block, at, why, before }
        })
        rows.forEach((row, index) => {
          for (const later of rows.slice(index + 1)) {
            const why = [row.why, later.why].filter((name) => name !== null)
            // Two steering posts are told apart by their times; a block's own lines stay together.
            const told =
              (row.block === later.block && !why.includes('hand-off before it earlier')) ||
              (why.length === 2 && why.every((name) => name === 'steering post earlier'))
            const sides = [row, later].map(({ line }) => line.rootSequence ?? line.sequence)
            // Each block surely reads after the posts older than the request it serves.
            const split =
              (row.at < later.before && row.at >= sides[1]!) ||
              (later.at < row.before && later.at >= sides[0]!)
            if (!told && split) {
              why.forEach((name) => excluded.add(name))
              continue
            }
            compared += 1
            if (place.get(row.line)! > place.get(later.line)!) {
              misplaced.push(`room ${seed} from ${from}: ${row.line.id}, ${later.line.id}`)
            }
          }
        })
      }
    }
    expect(misplaced).toEqual([])
    expect(compared).toBeGreaterThan(100_000)
    expect([...excluded].toSorted()).toEqual([
      'hand-off before it earlier',
      'later post earlier',
      'steering post earlier',
      'woken line earlier'
    ])
  })
})
