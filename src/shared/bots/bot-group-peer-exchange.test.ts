import { expect, it } from 'vitest'
import { foldBotGroupPeerExchanges, nextBotGroupFold } from './bot-group-peer-exchange'
import type { BotGroupMessage, BotGroupTurn } from './bot-group-schema'

const FINAL = { reply: 'Ship on Thursday', outcome: 'success' } as const
const ANSWERED = { reply: null, answer: 'Looks fine', outcome: 'success' } as const
const bot = (id: string) => ({ id, name: id })

let sequence = 0
function line(
  id: string,
  member: string,
  saved: Partial<BotGroupTurn>,
  rest: Partial<BotGroupMessage>
): BotGroupMessage {
  sequence += 1
  return {
    id,
    groupId: 'room',
    sequence,
    author: { kind: 'bot', ...bot(member) },
    text: '',
    createdAt: sequence,
    rootRequestId: 'post',
    turns: [
      {
        operationId: id,
        botId: member,
        botName: member,
        avatar: null,
        agent: 'claude',
        sessionId: `session-${member}`,
        ...saved
      }
    ],
    ...rest
  }
}
const post = (saved: Partial<BotGroupTurn>) =>
  line('post', 'lead', saved, { author: { kind: 'owner' }, rootRequestId: undefined })
const ask = (id: string, from: string, to: string, saved: Partial<BotGroupTurn> = ANSWERED) =>
  line(id, to, saved, { requester: bot(from) })
const read = (id: string, reader: string, asked: string[], saved: Partial<BotGroupTurn>) =>
  line(id, reader, saved, { answeredBy: bot('peer'), answeredLines: asked })
const keptBy = (operationId: string) =>
  ({ reply: null, openerKeepsTurn: true, keptBy: operationId }) as const

const shown = (rows: BotGroupMessage[]) =>
  foldBotGroupPeerExchanges(rows).map(({ id, exchanges }) => ({
    id,
    folded: [...(exchanges?.values() ?? [])].flat().map((row) => row.id)
  }))
const plain = (...ids: string[]) => ids.map((id) => ({ id, folded: [] }))

it('folds an exchange into the words it led to, through a reader that waited and a peer that asked on', () => {
  expect(
    shown([
      post({ reply: 'Asking the others', outcome: 'success' }),
      ask('ask-a', 'lead', 'a'),
      ask('ask-b', 'lead', 'b'),
      ask('a-asks-c', 'a', 'c'),
      read('a-reads-c', 'a', ['a-asks-c'], keptBy('ask-a')),
      read('waited', 'lead', ['ask-a'], { reply: null, outcome: 'success' }),
      read('answered', 'lead', ['ask-b'], FINAL)
    ])
  ).toEqual([
    ...plain('post'),
    {
      id: 'answered',
      folded: ['ask-a', 'ask-b', 'a-asks-c', 'a-reads-c', 'waited', 'answered']
    }
  ])
})

it('never hides an exchange that is still running, failed, or led to no words in the room', () => {
  const rooms = [
    // The asker is still working, then ended quietly, then is reading the reply.
    [post({}), ask('ask', 'lead', 'a'), read('read', 'lead', ['ask'], keptBy('post'))],
    [
      post({ reply: null, outcome: 'success' }),
      ask('ask', 'lead', 'a'),
      read('read', 'lead', ['ask'], keptBy('post'))
    ],
    [post(FINAL), ask('ask', 'lead', 'a'), read('read', 'lead', ['ask'], {})],
    // The peer is working on after it answered, failed, or ended without saying how. The line
    // that read its answer stays with it, whether that turn spoke or another one did.
    ...[
      { answer: 'Looks fine' },
      { reply: null, answer: 'Looks fi', outcome: 'failure' as const }
    ].flatMap((peer) =>
      [FINAL, keptBy('post')].map((reader) => [
        post(FINAL),
        ask('ask', 'lead', 'a', peer),
        read('read', 'lead', ['ask'], reader)
      ])
    ),
    [post(FINAL), ask('ask', 'lead', 'a', { reply: null }), read('read', 'lead', ['ask'], FINAL)],
    // Records from before the host saved these links.
    [
      post(FINAL),
      ask('ask', 'lead', 'a'),
      read('read', 'lead', ['ask'], { reply: null, openerKeepsTurn: true }),
      ask('ask-b', 'lead', 'b', {}),
      read('read-b', 'lead', [], FINAL)
    ]
  ]
  for (const rows of rooms) {
    expect(shown(rows)).toEqual(plain(...rows.map(({ id }) => id)))
  }
})

it('folds what one read answered whole, once every request in it is loaded and done', () => {
  const room = (reader: Partial<BotGroupTurn>, b: Partial<BotGroupTurn>) => [
    post(FINAL),
    ask('ask-a', 'lead', 'a'),
    ask('ask-b', 'lead', 'b', b),
    read('read', 'lead', ['ask-a', 'ask-b'], reader)
  ]
  for (const reader of [FINAL, keptBy('post')]) {
    expect(shown(room(reader, { answer: 'Looks fine' }))).toEqual(
      plain('post', 'ask-a', 'ask-b', 'read')
    )
  }
  expect(shown(room(keptBy('post'), ANSWERED))).toEqual([
    { id: 'post', folded: ['ask-a', 'ask-b', 'read'] }
  ])

  // The page starts after the request that `waited` answered.
  expect(
    shown([
      read('waited', 'lead', ['earlier page'], { reply: null, outcome: 'success' }),
      ask('ask-b', 'lead', 'b'),
      read('answered', 'lead', ['ask-b'], FINAL)
    ])
  ).toEqual([...plain('waited'), { id: 'answered', folded: ['ask-b', 'answered'] }])
})

it('keeps members that read each other’s replies, and what already folded into them', () => {
  const rows = [
    post(FINAL),
    ask('ask-b', 'lead', 'b', FINAL),
    ask('b-asks-c', 'b', 'c'),
    read('b-reads-c', 'b', ['b-asks-c'], keptBy('ask-b')),
    ask('b-asks-lead', 'b', 'lead', FINAL),
    read('b-reads-lead', 'b', ['b-asks-lead'], keptBy('ask-b'))
  ]
  const loop = [...rows, read('lead-reads-b', 'lead', ['ask-b'], keptBy('b-asks-lead'))]
  expect(shown(loop)).toEqual([
    ...plain('post'),
    { id: 'ask-b', folded: ['b-asks-c', 'b-reads-c'] },
    ...plain('b-asks-lead', 'b-reads-lead', 'lead-reads-b')
  ])
})

it('leaves an exchange under a reader who scrolled up until they are back at the end', () => {
  const [asked, took] = [ask('ask', 'lead', 'a'), read('read', 'lead', ['ask'], keptBy('post'))]
  const ids = (fold: ReturnType<typeof nextBotGroupFold>) => fold.shown.map(({ id }) => id)
  const working = nextBotGroupFold(null, [post({}), asked, took], false)

  const finished = [post(FINAL), asked, took]
  const reading = nextBotGroupFold(working, finished, true)
  expect(ids(reading)).toEqual(['post', 'ask', 'read'])
  const back = nextBotGroupFold(reading, finished, false)
  expect(ids(back)).toEqual(['post'])
  // Nor does what folded into a peer's words move on to a newer answer.
  const nested = [
    post(FINAL),
    ask('ask-a', 'lead', 'a', FINAL),
    ask('a-asks-b', 'a', 'b'),
    read('a-reads-b', 'a', ['a-asks-b'], keptBy('ask-a'))
  ]
  const before = nextBotGroupFold(null, nested, false)
  const after = nextBotGroupFold(before, [...nested, read('new', 'lead', ['ask-a'], FINAL)], true)
  expect(ids(after)).toEqual(['post', 'ask-a', 'new'])
  expect(after.shown[1]?.exchanges?.size).toBe(1)
  // Scrolling up again, or a late line for the same answer, does not take it apart.
  const late = [...finished, read('late', 'lead', [], keptBy('post'))]
  expect(ids(nextBotGroupFold(nextBotGroupFold(back, finished, true), late, true))).toEqual([
    'post'
  ])
})
