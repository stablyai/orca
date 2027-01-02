import { expect, it } from 'vitest'
import { activeBotGroupRemoteBotCount } from './bot-group'
import { botGroupRoomTimeline, phoneRowHasPeerLine } from './bot-group-room-order'
import type {
  BotGroupMessage,
  BotGroupPostedReply,
  BotGroupRemoteAsk,
  BotGroupTurn
} from './bot-group-schema'
import { botGroupTurnEndFields } from './bot-group-turn-end'
import { isBotGroupPersonPost } from './bot-group-turn-takeovers'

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

it('keeps the next answer below a report that finished first on the same member session', () => {
  const pending = { ...turn('answer'), reply: undefined, placed: true as const }
  const question = {
    ...line('question', 2),
    text: 'Check [this report](https://example.org) [Image #1]',
    images: [{ name: 'output.png', path: 'output.png', bytes: 1 }],
    turns: [pending]
  }
  const report = {
    ...line('mail:scout:worker', 3),
    author: { kind: 'bot' as const, id: 'scout', name: 'Scout' },
    serves: { id: 'post' },
    turns: [{ ...turn('report'), endedAt: 40, placed: true as const, mailbox: true as const }]
  }
  expect(shown([question, report], [])).toEqual(['question', 'report', 'answer'])
  expect(botGroupRoomTimeline([question, report]).at(-1)?.question).toEqual({
    id: 'question',
    text: 'Check this report'
  })
  const album = {
    ...question,
    text: '[Image #1] [Image #2]',
    images: [...question.images, { name: 'other.png', path: 'other.png', bytes: 2 }]
  }
  expect(botGroupRoomTimeline([album, report]).at(-1)?.question).toEqual({
    id: 'question',
    imageCount: 2
  })
  const other = { ...question, turns: [{ ...pending, sessionId: 'another-session' }] }
  expect(shown([other, report], [])).toEqual(['answer', 'report'])
})

it('orders a mail reply after the new question but before its later or still pending answer', () => {
  const report = posted('report', 3, 40)
  const later = posted('later-report', 3, 60)
  const question = line('question', 3)
  const answer = { ...turn('answer'), endedAt: 50 }
  const unsaved = { ...turn('unsaved'), reply: undefined }
  const running = {
    ...turn('running'),
    botId: 'other',
    sessionId: 'other',
    reply: undefined,
    placed: true as const
  }
  const quick = { ...turn('quick'), botId: 'fast', sessionId: 'fast', endedAt: 30 }
  const owner = { ...question, turns: [quick, unsaved, answer, running] }
  const messages = [line('post', 1), line('report', 2, ['post'], 40), owner]
  const replies = [later, report]
  const visible = (page: BotGroupMessage[]) =>
    botGroupRoomTimeline(page, replies).flatMap((row) => [
      ...(row.author.kind === 'owner' ? [row.id] : []),
      ...row.turns.map(({ operationId }) => operationId)
    ])
  const order = ['question', 'quick', 'unsaved', 'report', 'answer', 'later-report', 'running']
  expect(visible([owner])).toEqual(order)
  expect(visible(messages)).toEqual(['post', ...order])
  const separated = botGroupRoomTimeline(messages, replies).find(
    (row) => row.id === 'reply:answer'
  )!
  expect(isBotGroupPersonPost(separated)).toBe(true)
  expect(separated.question?.id).toBe('question')
})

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

it('places a turn that never ran by when its line was added', () => {
  const dead = (id: string, sequence: number, end: Pick<BotGroupTurn, 'error' | 'revoked'>) => ({
    ...line(id, sequence, ['asks']),
    turns: [{ ...turn(id), reply: undefined, ...end }]
  })
  const messages = [
    line('post', 1),
    line('asks', 2, ['earlier'], 20),
    dead('errored', 3, { error: 'Not started' }),
    dead('revoked', 4, { revoked: true }),
    line('later-post', 5),
    dead('errored-after', 30, { error: 'Not started' })
  ]
  expect(shown(messages, [posted('asks', 5, 20)])).toEqual([
    'post',
    'asks',
    'errored',
    'revoked',
    'later-post',
    'asks',
    'errored-after'
  ])
})

it('dates the end of a turn whose row could not prove one', () => {
  const row = {
    body: { kind: 'turn', turnId: 'cut', state: 'unverifiable', startedAt: 10 },
    observedAt: 10
  } as const
  expect(botGroupTurnEndFields({ ...row, recoveredAt: 40 }).endedAt).toBe(40)
  expect(botGroupTurnEndFields(row).endedAt).toBe(10)
  expect(botGroupTurnEndFields({ ...row, body: { ...row.body, state: 'running' } })).toEqual({})
})

it('names the question of an answer only where something stands between them', () => {
  const answer = (id: string, sequence: number, serves: BotGroupMessage['serves']) => ({
    ...line(id, sequence, []),
    rootRequestId: undefined,
    serves
  })
  const from = { id: 'juno', name: 'Juno', operationId: 'late' }
  const rows = [
    line('post', 1),
    answer('below', 2, { id: 'post', text: 'post?' }),
    line('other', 3),
    answer('late', 4, { id: 'post', text: 'post?' }),
    // Two answers to what the line right above them asked.
    answer('asked', 5, { id: 'post', text: 'late?', from }),
    answer('asked too', 6, { id: 'post', text: 'late?', from }),
    answer('last', 7, { id: 'other', text: 'other?' }),
    answer('gone', 8, { id: 'deleted', text: 'deleted?' })
  ]
  const quotes = (hasEarlier: boolean) =>
    botGroupRoomTimeline(rows, [], hasEarlier).flatMap(({ id, question }) =>
      question ? [`${id}: ${question.text}`] : []
    )
  const found = ['late: post?', 'last: other?']
  expect(quotes(false)).toEqual(found)
  // Its question may stand on a page not loaded yet.
  expect(quotes(true)).toEqual([...found, 'gone: deleted?'])
  // An unchanged line stays the same row, so a new message draws none again.
  expect(botGroupRoomTimeline(rows)[3]).toBe(botGroupRoomTimeline([...rows, line('new', 9)])[3])
})

it('names the question of a late answer below a hand-off of the same request', () => {
  const by = (id: string, sequence: number, serves: BotGroupMessage['serves']) => ({
    ...line(id, sequence, []),
    serves
  })
  const from = { id: 'juno', name: 'Juno', operationId: 'juno-turn' }
  const rows = [
    { ...line('post', 1), turns: [turn('juno-turn')] },
    by('kai', 2, { id: 'post', text: 'ask Kai and Sam', from }),
    by('nova', 3, { id: 'post', text: 'ask Nova', from: { ...from, operationId: 'kai' } }),
    by('sam', 4, { id: 'post', text: 'ask Kai and Sam', from }),
    by('milo', 5, { id: 'post', text: 'post?' }),
    by('remy', 6, { id: 'post', text: 'post?' })
  ]
  expect(botGroupRoomTimeline(rows).flatMap(({ id, question }) => (question ? [id] : []))).toEqual([
    'sam',
    'milo',
    'remy'
  ])
})

it('counts an answer from another computer as standing between a question and its answer', () => {
  const at = { groupId: 'room', createdAt: 1, turns: [] }
  const rows = botGroupRoomTimeline([
    { ...at, id: 'q', sequence: 1, author: { kind: 'owner' }, text: 'q?' },
    {
      ...at,
      id: 'remote:m',
      sequence: 2,
      author: { kind: 'bot', id: 'atlas', name: 'Atlas' },
      text: ''
    },
    {
      ...at,
      id: 'reply:q-juno',
      sequence: 3,
      author: { kind: 'bot', id: 'juno', name: 'juno' },
      text: '',
      serves: { id: 'q', text: 'q?' }
    }
  ])
  expect(rows.at(-1)?.question?.id).toBe('q')
})

it('says on the phone who followed up over a local line, not over an answer from another computer', () => {
  const own = line('own', 2, [])
  const remoteAsks: BotGroupMessage['remoteAsks'] = [
    {
      environmentId: 'env',
      botId: 'atlas',
      chatSessionId: 'chat',
      computer: 'Build Box',
      joinedAfter: 0,
      name: 'Atlas',
      avatar: null,
      agent: 'claude',
      requestId: 'q',
      state: 'unknown',
      reply: { kind: 'answer', text: 'Hi' }
    }
  ]
  expect([own, { ...own, turns: [], remoteAsks }].map(phoneRowHasPeerLine)).toEqual([true, false])
})

it('counts distinct active remote bots in the stop window and respects fromSequence', () => {
  const ask = (overrides: Partial<BotGroupRemoteAsk> = {}): BotGroupRemoteAsk => ({
    environmentId: 'env-1',
    botId: 'atlas',
    chatSessionId: 'chat',
    computer: 'Build Box',
    joinedAfter: 0,
    name: 'Atlas',
    avatar: null,
    agent: 'claude',
    requestId: 'q-1',
    state: 'sent',
    ...overrides
  })
  const cases: [Partial<BotGroupRemoteAsk>, number][] = [
    [{ state: 'sending' }, 1],
    [{ state: 'sent' }, 1],
    [{ reply: { kind: 'answer', text: 'Done' } }, 0],
    [{ reply: { kind: 'answer', text: '' } }, 0],
    [{ reply: { kind: 'notice' } }, 0],
    [{ stopped: true }, 0],
    [{ state: 'failed' }, 0],
    [{ state: 'unknown' }, 0]
  ]
  expect(
    cases.map(([overrides]) =>
      activeBotGroupRemoteBotCount([{ sequence: 1, remoteAsks: [ask(overrides)] }])
    )
  ).toEqual(cases.map(([, expected]) => expected))
  const handoff = { ...line('handoff:t1:remote', 2, ['t1']), turns: [], remoteAsks: [ask()] }
  const filler = Array.from({ length: 39 }, (_, i) => ({ sequence: i + 2 }))
  expect([
    activeBotGroupRemoteBotCount([handoff]),
    activeBotGroupRemoteBotCount([
      { sequence: 1, remoteAsks: [ask()] },
      { sequence: 2, remoteAsks: [ask({ requestId: 'q-2' })] }
    ]),
    activeBotGroupRemoteBotCount([
      { sequence: 1, remoteAsks: [ask(), ask({ botId: 'nova', requestId: 'q-2' })] }
    ]),
    activeBotGroupRemoteBotCount([
      { sequence: 1, remoteAsks: [ask(), ask({ environmentId: 'env-2', requestId: 'q-2' })] }
    ]),
    activeBotGroupRemoteBotCount([{ sequence: 1, remoteAsks: [ask()] }, ...filler]),
    activeBotGroupRemoteBotCount([
      { sequence: 1, remoteAsks: [ask()] },
      ...filler,
      { sequence: 41 }
    ]),
    activeBotGroupRemoteBotCount([{ sequence: 5, remoteAsks: [ask()] }], 6),
    activeBotGroupRemoteBotCount([{ sequence: 5, remoteAsks: [ask()] }], 5)
  ]).toEqual([1, 1, 2, 2, 1, 0, 0, 1])
})
