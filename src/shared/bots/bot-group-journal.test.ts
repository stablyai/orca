import { expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../agent-session/journal/agent-session-journal-item-key'
import { agentSessionFailureWords } from '../agent-session/failures/agent-session-failure-words'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionCommandTurn } from '../agent-session/view/structured-agent-session-command-turn-identity'
import { botGroupCompletedText, readBotGroupDisplayTurn } from './bot-group'
import { botGroupTurnChain } from './bot-group-turn-chain.test-fixture'
import { createBotGroupJournalIndexer, indexBotGroupJournal } from './bot-group-journal'
import {
  botGroupAnsweredOperation,
  botGroupLatestOperation,
  botGroupTurnContinued,
  botGroupTurnOperation
} from './bot-group-turn-operations'
import { carriedOnStretch, rowsOfTurn } from './bot-group-turn-takeovers'

/** One turn `open` started, with `steer` joining it before a tool call and the room reply. */
function steeredTurn() {
  const turnItemId = 'turn-1'
  const scope = { kind: 'turn', turnItemId } as const
  const row = (
    itemId: string,
    sequence: number,
    body: AgentJournalRenderItem['body']
  ): AgentJournalRenderItem => ({
    itemId,
    sequence,
    revision: 1,
    observedAt: sequence,
    turnScope: scope,
    body
  })
  const opener = row(agentJournalSubmissionKey('open'), 1, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Open the turn' }]
  })
  const turn = row(turnItemId, 2, {
    kind: 'turn',
    turnId: '1',
    state: 'completed',
    userItemId: opener.itemId
  })
  const steer = row(agentJournalSubmissionKey('steer'), 3, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Join the turn' }]
  })
  const tool = row('tool', 4, { kind: 'tool-call', name: 'Read', input: {}, state: 'completed' })
  const reply = row('reply', 5, {
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text: 'One room reply' }]
  })
  const accepted = (clientMessageId: string, via: 'start' | 'steer'): AgentJournalSubmission => ({
    clientMessageId,
    fence: 1,
    payloadFingerprint: clientMessageId,
    dispatchState: 'accepted',
    providerItemId: null,
    reason: null,
    submittedAt: 1,
    resolvedAt: 2,
    answeredInTurn: { turnItemId, via }
  })
  const snapshot = {
    items: [opener, turn, steer, tool, reply],
    submissions: [accepted('steer', 'steer'), accepted('open', 'start')]
  }
  return { turnItemId, opener, turn, steer, tool, reply, snapshot }
}

it('keeps the reply under the operation that opened the turn when another wake steers into it', () => {
  const { turnItemId, opener, turn, steer, tool, reply, snapshot } = steeredTurn()
  const liveItems = createBotGroupJournalIndexer()(snapshot, ['open', 'steer'])
  const savedItems = indexBotGroupJournal(snapshot)
  expect(liveItems('open')).toEqual([opener, turn, steer, tool, reply])
  expect(liveItems('steer')).toEqual([turn])
  expect(liveItems.stretch('steer').openerKeepsTurn).toBe(true)
  expect(liveItems.stretch('open').openerKeepsTurn).toBeUndefined()
  const mail = {
    operationId: 'steer',
    botId: 'bot-0',
    botName: 'Scout',
    avatar: null,
    agent: 'codex',
    sessionId: 'session-1',
    mailbox: true
  } as const
  expect(readBotGroupDisplayTurn(mail, liveItems).openerKeepsTurn).toBe(true)
  expect(savedItems('steer')).toEqual([turn])
  expect(botGroupCompletedText(savedItems('open'))).toBe('One room reply')
  expect(botGroupCompletedText(savedItems('steer'))).toBeNull()
  expect(botGroupTurnOperation(snapshot, turnItemId)).toBe('open')
})

it('keeps one owner for the working status of a turn with a mail steer', () => {
  const { turn, snapshot } = steeredTurn()
  const running = {
    ...snapshot,
    items: snapshot.items.map((item) =>
      item === turn && item.body.kind === 'turn'
        ? { ...item, body: { ...item.body, state: 'running' as const } }
        : item
    )
  }
  const index = createBotGroupJournalIndexer()
  const both = index(running, ['open', 'steer'])
  expect(both.stretch('open').workingElsewhere).toBeUndefined()
  expect(both.stretch('steer').workingElsewhere).toBe(true)
  expect(index(running, ['steer']).stretch('steer').workingElsewhere).toBeUndefined()
})

it("gives a person's steered post the turn's reply from its own row on", () => {
  const { turnItemId, opener, turn, steer, tool, reply, snapshot } = steeredTurn()
  const people = (operationId: string) => operationId === 'open' || operationId === 'steer'
  const items = indexBotGroupJournal(snapshot, undefined, people)
  expect(items('open')).toEqual([opener, turn])
  expect(items('steer')).toEqual([turn, steer, tool, reply])
  expect(botGroupCompletedText(items('steer'))).toBe('One room reply')
  expect(botGroupTurnOperation(snapshot, turnItemId, undefined, people)).toBe('steer')
  expect(botGroupTurnContinued(snapshot, turnItemId, people)).toEqual(['open'])
  expect(botGroupLatestOperation(snapshot, turnItemId, people)).toBe('steer')
  // A turn no person's post opened (a mail wake's) keeps its reply with its opener.
  const onlySteer = (operationId: string) => operationId === 'steer'
  expect(indexBotGroupJournal(snapshot, undefined, onlySteer)('steer')).toEqual([turn])
  expect(botGroupTurnOperation(snapshot, turnItemId, undefined, onlySteer)).toBe('open')
  expect(botGroupTurnContinued(snapshot, turnItemId, onlySteer)).toEqual([])
  const steerOf = (read: typeof snapshot, takesOver: (operationId: string) => boolean) =>
    createBotGroupJournalIndexer()(read, ['open', 'steer'], undefined, takesOver).stretch('steer')
  // A person's steered post takes the turn over, so its opener doesn't keep it.
  expect(steerOf(snapshot, onlySteer).openerKeepsTurn).toBeUndefined()
  const trimmed = { ...snapshot, items: snapshot.items.filter((row) => row !== steer) }
  expect(steerOf(trimmed, people)).toEqual({ items: [turn] })
})

it('keeps the same follow-up boundary when the room pages its opener back in', () => {
  const { snapshot, turn, steer, tool, reply } = steeredTurn()
  const index = createBotGroupJournalIndexer()
  const page = index(snapshot, ['steer'], undefined, (id) => id === 'steer')
  expect(page('steer')).toEqual([turn, steer, tool, reply])
  const whole = index(snapshot, ['open', 'steer'], undefined, () => true)
  expect(whole.stretch('open').continuedBy).toBe('steer')
  expect(whole('steer')).toBe(page('steer'))
  expect(whole.stretch('steer').continuedBy).toBeUndefined()
})

it('does not move earlier work to a missing steer row through a reused provider id', () => {
  const { turnItemId, opener, steer, snapshot } = steeredTurn()
  const partial = {
    items: snapshot.items.filter((row) => row !== steer),
    submissions: snapshot.submissions.map((send) => ({ ...send, providerItemId: opener.itemId }))
  }
  const read = indexBotGroupJournal(partial, undefined, () => true)
  expect(read('open')).toEqual(partial.items)
  expect(botGroupTurnOperation(partial, turnItemId, undefined, () => true)).toBe('open')
})

it('reads a turn the agent woke itself in back to the newest turn a message opened', () => {
  const chain = botGroupTurnChain(['room', null, null])
  expect(botGroupTurnOperation(chain, 'turn-2')).toBeNull()
  expect(botGroupLatestOperation(chain, 'turn-2')).toBe('room')
  expect(botGroupLatestOperation(chain, 'turn-0')).toBe('room')
  expect(botGroupLatestOperation(chain, 'missing')).toBeNull()
})

it('stops at the newest opener even when an older one is the room request', () => {
  // The direct send is no room operation, so the member's ownership check refuses it.
  expect(botGroupLatestOperation(botGroupTurnChain(['room', 'direct', null]), 'turn-2')).toBe(
    'direct'
  )
})

it('saves a long reply from a whole character when its 16,000-unit tail starts inside an emoji', () => {
  const chain = botGroupTurnChain(['room'])
  chain.items.push({
    itemId: 'reply',
    sequence: chain.items.length + 1,
    revision: 1,
    observedAt: 1,
    turnScope: { kind: 'turn', turnItemId: 'turn-0' },
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: `🟢${'a'.repeat(15_999)}` }]
    }
  })
  expect(botGroupCompletedText(chain.items)).toBe('a'.repeat(15_999))
})

function sentTurns(
  rows: readonly (readonly [
    itemId: string,
    turnItemId: string,
    body: AgentJournalRenderItem['body']
  ])[]
) {
  const items = rows.map(([itemId, turnItemId, body], at): AgentJournalRenderItem => ({
    itemId,
    sequence: at + 1,
    revision: 1,
    observedAt: at + 1,
    turnScope: { kind: 'turn', turnItemId },
    body
  }))
  return indexBotGroupJournal({ items, submissions: [] })
}
const said = (
  role: 'user' | 'assistant' | 'system',
  text: string
): AgentJournalRenderItem['body'] => ({
  kind: 'message',
  role,
  blocks: [{ type: 'text', text }]
})
const ended = (
  turnId: string,
  userItemId?: string,
  outcome?: 'success' | 'failure'
): AgentJournalRenderItem['body'] => ({
  kind: 'turn',
  ...(outcome === undefined ? {} : { outcome }),
  turnId,
  state: 'completed',
  ...(userItemId === undefined ? {} : { userItemId })
})

it('keeps a message on the turn it opened when a later turn with no opener anchors to it too', () => {
  const message = agentJournalSubmissionKey('message')
  const read = sentTurns([
    [message, 'turn-1', said('user', 'Open the turn')],
    ['turn-1', 'turn-1', ended('1', message)],
    ['reply-1', 'turn-1', said('assistant', 'First reply')],
    ['turn-2', 'turn-2', ended('2')],
    ['reply-2', 'turn-2', said('assistant', 'Second reply')]
  ])
  expect(botGroupCompletedText(read('message'))).toBe('First reply')
})

it('reads a message sent mid-turn from the turn it opened, not the turn it sits in', () => {
  const owner = agentJournalSubmissionKey('owner')
  const mail = agentJournalSubmissionKey('mail')
  const read = sentTurns([
    [owner, 'turn-1', said('user', 'Hand off')],
    ['turn-1', 'turn-1', ended('1', owner)],
    ['handoff', 'turn-1', said('assistant', 'Handing off.')],
    [mail, 'turn-1', said('user', "The peer's reply.")],
    ['turn-2', 'turn-2', ended('2', mail)],
    ['answer', 'turn-2', said('assistant', 'The answer.')]
  ])
  expect(botGroupCompletedText(read('owner'))).toBe('Handing off.')
  expect(botGroupCompletedText(read('mail'))).toBe('The answer.')
})

it('posts an Antigravity reply without the wake prompt it echoed', () => {
  const message = agentJournalSubmissionKey('message')
  const echo =
    'user\n<USER_REQUEST>\nCheck the deploy.\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 09:00\n</ADDITIONAL_METADATA>'
  const read = sentTurns([
    [message, 'turn-1', said('user', 'Check the deploy.')],
    ['turn-1', 'turn-1', ended('1', message)],
    [
      'legacy:antigravity:session:step%3A2',
      'turn-1',
      said('assistant', `Deploy is green.\n${echo}`)
    ]
  ])
  expect(botGroupCompletedText(read('message'))).toBe('Deploy is green.')
})

it('gives a turn the agent woke in after a compaction to the post before it', () => {
  const { items, submissions } = botGroupTurnChain(['room', 'compact', null])
  const { itemId } = structuredAgentSessionCommandTurn('compact')
  const chain = {
    items: items.map((item) => (item.itemId === 'turn-1' ? { ...item, itemId } : item)),
    submissions: submissions.map((sent) =>
      sent.clientMessageId === 'compact'
        ? { ...sent, answeredInTurn: { turnItemId: itemId, via: 'start' as const } }
        : sent
    )
  }
  expect(botGroupLatestOperation(chain, 'turn-2')).toBe('room')
})

it("gives a cut answer the turns Orca's own continue carries it on in", () => {
  const chain = botGroupTurnChain(['room', 'continue-1', 'continue-2', 'next'])
  const continued = new Set(['continue-1', 'continue-2'])
  const submissions = chain.submissions.map((send) =>
    continued.has(send.clientMessageId) ? { ...send, origin: 'host' as const } : send
  )
  const items = chain.items.map((item) => {
    const running = item.itemId === 'turn-2' && item.body.kind === 'turn'
    return running ? { ...item, body: { ...item.body, state: 'running' as const } } : item
  })
  const saved = {
    operationId: 'room',
    botId: 'bot-0',
    botName: 'Scout',
    avatar: null,
    agent: 'codex',
    sessionId: 'session-1',
    reply: null,
    outcome: 'failure'
  } as const
  const read = (rows: typeof items) =>
    readBotGroupDisplayTurn(
      saved,
      createBotGroupJournalIndexer()({ items: rows, submissions }, ['room', 'next'])
    )
  const turnOf = (rows: ReturnType<typeof read>) =>
    rows.journalItems.filter((item) => item.body.kind === 'turn').map((item) => item.itemId)
  expect(turnOf(read(items))).toEqual(['turn-2'])
  expect(read(items).turn.outcome).toBeUndefined()
  expect(turnOf(read(chain.items))).toEqual(['turn-2'])
  expect(read(chain.items).turn.outcome).toBe('failure')
  expect(botGroupAnsweredOperation({ items, submissions }, 'turn-2')).toBe('room')
  expect(botGroupAnsweredOperation({ items, submissions }, 'turn-3')).toBe('next')
})

type SentTurn = {
  send: string
  /** The member opened it on its own: `send` only names its rows. */
  woken?: true
  /** Sent by Orca itself. */
  host?: true
  command?: true
  failed?: true
  /** It holds only Orca's notices: the member wrote nothing. */
  quiet?: true
  steers?: readonly { send: string; host?: true }[]
}

/** Turns of one send each. `codex` names rows, records and sends by the provider's own ids, which
 *  its steers reuse, and states no answered turn for an opener. */
function sentJournal(turns: readonly SentTurn[], provider: 'orca' | 'codex' = 'orca') {
  const items: AgentJournalRenderItem[] = []
  const submissions: AgentJournalSubmission[] = []
  turns.forEach((turn, at) => {
    const turnItemId = turn.command
      ? structuredAgentSessionCommandTurn(turn.send).itemId
      : `turn-${at}`
    const providerItemId = provider === 'codex' ? `codex:thread:${at}:1` : null
    const add = (itemId: string, body: AgentJournalRenderItem['body']) =>
      items.push({
        itemId,
        sequence: items.length + 1,
        revision: 1,
        observedAt: 1,
        turnScope: { kind: 'turn', turnItemId },
        body
      })
    const send = (id: string, via: 'start' | 'steer', host?: true) =>
      submissions.push({
        clientMessageId: id,
        fence: 1,
        payloadFingerprint: id,
        dispatchState: 'accepted',
        providerItemId,
        reason: null,
        submittedAt: 1,
        resolvedAt: 2,
        ...(host ? { origin: 'host' as const } : {}),
        ...(provider === 'codex' && via === 'start' ? {} : { answeredInTurn: { turnItemId, via } })
      })
    const openerRow = turn.woken
      ? turnItemId
      : (providerItemId ?? agentJournalSubmissionKey(turn.send))
    if (!turn.woken) {
      send(turn.send, 'start', turn.host)
      add(openerRow, said('user', turn.send))
    }
    const outcome = turn.failed ? 'failure' : 'success'
    add(turnItemId, ended(String(at), openerRow, turn.quiet ? outcome : undefined))
    add(`${turn.send}:reply`, said(turn.quiet ? 'system' : 'assistant', turn.send))
    for (const steer of turn.steers ?? []) {
      send(steer.send, 'steer', steer.host)
      add(agentJournalSubmissionKey(steer.send), said('user', steer.send))
      add(`${steer.send}:reply`, said('assistant', steer.send))
    }
    if (turn.failed) {
      add(`${turn.send}:failure`, {
        kind: 'status',
        ...agentSessionFailureWords({ kind: 'usageLimitReached' }, { surface: 'row' })
      })
    }
  })
  return { items, submissions }
}

const post = (send: string, more: Partial<SentTurn> = {}): SentTurn => ({ send, ...more })
const goesOn = (send: string, more: Partial<SentTurn> = {}): SentTurn => ({
  send,
  host: true,
  ...more
})
const without = (journal: ReturnType<typeof sentJournal>, ...itemIds: string[]) => ({
  ...journal,
  items: journal.items.filter((item) => !itemIds.includes(item.itemId))
})

function runningJournal(turns: readonly SentTurn[]) {
  const journal = sentJournal(turns)
  const lastTurn = journal.items.findLast(({ body }) => body.kind === 'turn')
  return {
    ...journal,
    items: journal.items.map((item) =>
      item === lastTurn && item.body.kind === 'turn'
        ? { ...item, body: { ...item.body, state: 'running' as const } }
        : item
    )
  }
}

it('keeps the working status with the person who took over before a mail steer', () => {
  const running = runningJournal([
    post('open', { steers: [{ send: 'follow-up' }, { send: 'mail' }] })
  ])
  const index = createBotGroupJournalIndexer()
  const people = (id: string) => id === 'open' || id === 'follow-up'
  const room = index(running, ['open', 'follow-up', 'mail'], undefined, people)
  expect(room.stretch('open').continuedBy).toBe('follow-up')
  expect(room.stretch('follow-up').workingElsewhere).toBeUndefined()
  expect(room.stretch('mail').workingElsewhere).toBe(true)
  expect(
    index(running, ['mail'], undefined, people).stretch('mail').workingElsewhere
  ).toBeUndefined()
  const withoutOpener = { ...running, submissions: running.submissions.slice(1) }
  const older = index(withoutOpener, ['follow-up', 'mail'], undefined, people)
  expect(older.stretch('mail').workingElsewhere).toBe(true)
  expect(older.stretch('follow-up').workingElsewhere).toBeUndefined()
})

it('gives a running turn one visible mail status when its opener is on an older page', () => {
  const running = runningJournal([
    post('open', { steers: [{ send: 'mail-1' }, { send: 'mail-2' }] })
  ])
  const page = createBotGroupJournalIndexer()(
    running,
    ['mail-1', 'mail-2'],
    undefined,
    (id) => id === 'open'
  )
  expect(page.stretch('mail-1').workingElsewhere).toBe(true)
  expect(page.stretch('mail-2').workingElsewhere).toBeUndefined()
})

it('keeps the working status on the original post when a mail steer joins an Orca continuation', () => {
  const running = runningJournal([post('open'), goesOn('resume', { steers: [{ send: 'mail' }] })])
  const page = createBotGroupJournalIndexer()(
    running,
    ['open', 'mail'],
    undefined,
    (id) => id === 'open'
  )
  expect(page.stretch('open').carryingOn).toBe(true)
  expect(page.stretch('mail').workingElsewhere).toBe(true)
})

const chained = [post('a'), goesOn('c1'), goesOn('c2'), post('b'), goesOn('c3')]
const steered = [
  post('a', { steers: [{ send: 'joined' }] }),
  goesOn('c1'),
  post('b', { steers: [{ send: 'c2', host: true }] })
]

/** Each post with the replies shown under it. */
it.each<[string, ReturnType<typeof sentJournal>, Record<string, string[]>]>([
  ['no continue', sentJournal([post('a'), post('b')]), { a: ['a'], b: ['b'] }],
  ['one', sentJournal([post('a'), goesOn('c1'), post('b')]), { a: ['a', 'c1'], b: ['b'] }],
  [
    'several in a row, and a post between two',
    sentJournal(chained),
    { a: ['a', 'c1', 'c2'], b: ['b', 'c3'] }
  ],
  [
    'after a usage limit',
    sentJournal([post('a', { failed: true }), goesOn('c1', { failed: true }), goesOn('c2')]),
    { a: ['a', 'c1', 'c2'] }
  ],
  [
    'after a restart and an idle compaction',
    sentJournal([post('a'), goesOn('compact', { command: true }), goesOn('c1')]),
    { a: ['a', 'c1'] }
  ],
  [
    "after a person's own command",
    sentJournal([post('a'), post('compact', { command: true }), goesOn('c1')]),
    { a: ['a', 'c1'], compact: ['compact'] }
  ],
  [
    'steered posts and a steered continue',
    sentJournal(steered),
    { a: ['a'], joined: ['joined', 'c1'], b: ['b', 'c2', 'b', 'c2'] }
  ],
  [
    'a woken turn, whose own room line it goes on in',
    sentJournal([post('a'), post('w', { woken: true, failed: true }), goesOn('c1'), goesOn('c2')]),
    { a: ['a'] }
  ],
  [
    'past a woken turn that only took in notices',
    sentJournal([
      post('a', { failed: true }),
      post('w', { woken: true, quiet: true }),
      goesOn('c1')
    ]),
    { a: ['a', 'c1'] }
  ],
  [
    'a woken turn that failed with only notices',
    sentJournal([post('a'), post('w', { woken: true, quiet: true, failed: true }), goesOn('c1')]),
    { a: ['a'] }
  ],
  [
    'a woken turn a post steered into',
    sentJournal([
      post('a'),
      post('w', { woken: true, steers: [{ send: 'joined' }] }),
      goesOn('c1')
    ]),
    { a: ['a'], joined: ['joined', 'c1'] }
  ],
  [
    'its post in an older page',
    { ...sentJournal(chained), items: sentJournal(chained).items.slice(4) },
    { a: [], b: ['b', 'c3'] }
  ],
  [
    'its post and that send in an older page',
    {
      items: sentJournal(chained).items.slice(3),
      submissions: sentJournal(chained).submissions.slice(1)
    },
    { a: [], b: ['b', 'c3'] }
  ],
  [
    'a missing turn record',
    without(sentJournal(chained), 'turn-3'),
    { a: ['a', 'c1', 'c2', 'c3'], b: ['b'] }
  ],
  [
    'past a turn no loaded send opened',
    {
      ...sentJournal(chained),
      submissions: sentJournal(chained).submissions.filter((send) => send.clientMessageId !== 'c1')
    },
    { a: ['a', 'c2'], b: ['b', 'c3'] }
  ],
  [
    'missing message rows',
    without(sentJournal(chained), ...['a', 'c1', 'c3'].map(agentJournalSubmissionKey)),
    { a: ['a', 'c1', 'c2'], b: ['b', 'c3'] }
  ],
  [
    "provider's own names for the rows",
    sentJournal(chained, 'codex'),
    { a: ['a', 'c1', 'c2'], b: ['b', 'c3'] }
  ],
  [
    "a steer that reuses its opener's provider name",
    sentJournal(steered, 'codex'),
    { a: ['a'], joined: ['joined', 'c1'], b: ['b', 'c2', 'b', 'c2'] }
  ]
])('puts what Orca carried on under the post it belongs to: %s', (_name, journal, shown) => {
  const posts = Object.keys(shown)
  const people = (operationId: string) => posts.includes(operationId)
  const live = createBotGroupJournalIndexer()(journal, posts, undefined, people)
  const replies = posts.map((id) => [
    id,
    live(id).flatMap(({ itemId }) => (itemId.endsWith(':reply') ? [itemId.slice(0, -6)] : []))
  ])
  expect(Object.fromEntries(replies)).toEqual(shown)

  // The host still searches turn by turn to save an end; both must name the same post.
  const alone = createBotGroupJournalIndexer()(
    {
      ...journal,
      submissions: journal.submissions.map((send) => ({ ...send, origin: undefined }))
    },
    posts,
    undefined,
    people
  )
  const expected = new Map(posts.map((id) => [id, alone.stretch(id)]))
  for (const send of journal.submissions.filter(({ origin }) => origin === 'host')) {
    const { turnId } = live.readOperation(send.clientMessageId)
    const operation = turnId && botGroupAnsweredOperation(journal, turnId, people)
    const cut = operation && expected.get(operation)
    if (cut) {
      expected.set(operation, carriedOnStretch(cut, rowsOfTurn(journal, turnId)))
    }
  }
  expect(new Map(posts.map((id) => [id, live.stretch(id)]))).toEqual(expected)
})

it('answers the post when Orca goes on past a woken turn that only took in notices', () => {
  const journal = sentJournal([
    post('a', { failed: true }),
    post('w', { woken: true, quiet: true }),
    goesOn('c1')
  ])
  expect(botGroupAnsweredOperation(journal, 'turn-2')).toBe('a')
})
