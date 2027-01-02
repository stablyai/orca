import { expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../../agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../agent-session/journal/agent-session-journal-types'
import { botGroupCompletedText, readBotGroupDisplayTurn, withBotGroupTurnAnswer } from './bot-group'
import { botGroupTurnChain } from './bot-group-turn-chain.test-fixture'
import { createBotGroupJournalIndexer, indexBotGroupJournal } from './bot-group-journal'
import { structuredAgentTurnAnchors } from '../../native-chat/transcript/turns/native-chat-turn-membership'
import {
  botGroupAnsweredOperation,
  botGroupLatestOperation,
  botGroupTurnContinued,
  botGroupTurnOperation
} from './bot-group-turn-operations'
import { botGroupSendOperation, indexTurnTakeovers } from './bot-group-turn-takeovers'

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

it('draws an agent switch with the first room turn after it, and no other', () => {
  const { opener, turn, steer, tool, reply, snapshot } = steeredTurn()
  const agentSwitch: AgentJournalRenderItem = {
    itemId: 'switch',
    sequence: 0,
    revision: 1,
    observedAt: 0,
    turnScope: { kind: 'thread' },
    body: {
      kind: 'status',
      presentation: 'harness-switched',
      text: 'Switched from Claude to Codex',
      harnessSwitch: { fromAgent: 'claude', toAgent: 'codex' }
    }
  }
  const later = { ...turn, itemId: 'turn-2', sequence: 6, turnScope: undefined }
  const items = [agentSwitch, ...snapshot.items, later]
  const read = indexBotGroupJournal({ ...snapshot, items })
  expect(read('open')).toEqual([agentSwitch, opener, turn, steer, tool, reply])
  expect(read('steer')).toEqual([turn])
})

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
const said = (role: 'user' | 'assistant', text: string): AgentJournalRenderItem['body'] => ({
  kind: 'message',
  role,
  blocks: [{ type: 'text', text }]
})
const ended = (turnId: string, userItemId?: string): AgentJournalRenderItem['body'] => ({
  kind: 'turn',
  turnId,
  state: 'completed',
  ...(userItemId === undefined ? {} : { userItemId })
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

it('does not borrow another running turn for a follow-up until it is settled', () => {
  const first = agentJournalSubmissionKey('first')
  const second = agentJournalSubmissionKey('second')
  const row = (
    itemId: string,
    sequence: number,
    turnItemId: string,
    body: AgentJournalRenderItem['body']
  ): AgentJournalRenderItem => ({
    itemId,
    sequence,
    revision: 1,
    observedAt: sequence,
    turnScope: { kind: 'turn', turnItemId },
    body
  })
  const running = (
    turnId: string,
    userItemId: string,
    startedAt: number
  ): AgentJournalRenderItem['body'] => ({
    kind: 'turn',
    turnId,
    state: 'running',
    userItemId,
    startedAt
  })
  const firstItems: AgentJournalRenderItem[] = [
    row(first, 1, 'turn-1', said('user', 'First prompt')),
    row('turn-1', 2, 'turn-1', running('1', first, 1000)),
    row('tool-1', 3, 'turn-1', { kind: 'tool-call', name: 'Read', input: {}, state: 'running' }),
    row(second, 4, 'turn-1', said('user', 'Second prompt'))
  ]
  const submissions: AgentJournalSubmission[] = [
    {
      clientMessageId: 'first',
      fence: 1,
      payloadFingerprint: 'first',
      dispatchState: 'accepted',
      providerItemId: null,
      reason: null,
      submittedAt: 1000,
      resolvedAt: 1001,
      answeredInTurn: { turnItemId: 'turn-1', via: 'start' }
    },
    {
      clientMessageId: 'second',
      fence: 1,
      payloadFingerprint: 'second',
      dispatchState: 'pending',
      providerItemId: null,
      reason: null,
      submittedAt: 1500,
      resolvedAt: null
    }
  ]

  const indexBefore = createBotGroupJournalIndexer()({ items: firstItems, submissions }, [
    'first',
    'second'
  ])
  expect(indexBefore.readOperation('first').turnId).toBe('turn-1')
  expect(indexBefore.readOperation('second').turnId).toBeUndefined()
  expect(indexBefore.readTurn('second')).toEqual({ items: [] })
  expect(indexBefore('first').map((item) => item.itemId)).toEqual([
    first,
    'turn-1',
    'tool-1',
    second
  ])
  expect(indexBefore('second')).toEqual([])

  const secondItems: AgentJournalRenderItem[] = [
    ...firstItems,
    row('turn-2', 5, 'turn-2', running('2', second, 2000)),
    row('reply-2', 6, 'turn-2', said('assistant', 'Second reply'))
  ]
  const indexAfter = createBotGroupJournalIndexer()({ items: secondItems, submissions }, [
    'first',
    'second'
  ])
  expect(indexAfter.readOperation('second').turnId).toBe('turn-2')
  expect(indexAfter.readTurn('second').items.map((item) => item.itemId)).toEqual([
    'turn-2',
    'reply-2'
  ])

  const stoppedItems = firstItems.map((item) =>
    item.itemId === 'turn-1' ? { ...item, body: ended('1', first) } : item
  )
  const stopped = createBotGroupJournalIndexer()(
    {
      items: stoppedItems,
      submissions: [
        submissions[0]!,
        { ...submissions[1]!, dispatchState: 'accepted', notAnswered: 'stop', resolvedAt: 1600 }
      ]
    },
    ['first', 'second']
  )
  expect(stopped.readOperation('second').turnId).toBe('turn-1')
  expect(stopped('second')).toEqual(stoppedItems)
})

it('resolves provider-anchored turns and keeps unanchored turnScope fallbacks intact', () => {
  const row = (
    itemId: string,
    sequence: number,
    turnItemId: string,
    body: AgentJournalRenderItem['body']
  ): AgentJournalRenderItem => ({
    itemId,
    sequence,
    revision: 1,
    observedAt: sequence,
    turnScope: { kind: 'turn', turnItemId },
    body
  })
  const submission = (
    clientMessageId: string,
    providerItemId: string | null = null
  ): AgentJournalSubmission => ({
    clientMessageId,
    fence: 1,
    payloadFingerprint: clientMessageId,
    dispatchState: 'accepted',
    providerItemId,
    reason: null,
    submittedAt: 1,
    resolvedAt: 2
  })

  // Provider-anchored opener sitting in its own turn resolves directly via providerItemId.
  const ownProviderTurn = createBotGroupJournalIndexer()(
    {
      items: [
        row('prov-own', 1, 'turn-own', said('user', 'Own provider turn')),
        row('turn-own', 2, 'turn-own', ended('own', 'prov-own')),
        row('reply-own', 3, 'turn-own', said('assistant', 'Own provider answer'))
      ],
      submissions: [submission('own-op', 'prov-own')]
    },
    ['own-op']
  )
  expect(ownProviderTurn.readOperation('own-op').turnId).toBe('turn-own')
  expect(botGroupCompletedText(ownProviderTurn('own-op'))).toBe('Own provider answer')

  // When a turn record is unloaded (no anchor for rowTurn), rowTurn still resolves unless the prompt opened a loaded turn.
  const pagedKey = agentJournalSubmissionKey('paged')
  const movedKey = agentJournalSubmissionKey('moved')
  const unanchored = createBotGroupJournalIndexer()(
    {
      items: [
        row(pagedKey, 1, 'turn-old', said('user', 'Earlier')),
        row('reply-old', 2, 'turn-old', said('assistant', 'Still here')),
        row(movedKey, 3, 'turn-old', said('user', 'Opened newer')),
        row('turn-new', 4, 'turn-new', ended('new', movedKey)),
        row('reply-new', 5, 'turn-new', said('assistant', 'Newer answer'))
      ],
      submissions: []
    },
    ['paged', 'moved']
  )
  expect(unanchored.readOperation('paged').turnId).toBe('turn-old')
  expect(unanchored('paged').map((item) => item.itemId)).toEqual([pagedKey, 'reply-old', movedKey])
  expect(unanchored.readOperation('moved').turnId).toBe('turn-new')
  expect(botGroupCompletedText(unanchored('moved'))).toBe('Newer answer')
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
    outcome: 'failure',
    endedAt: 123,
    answer: 'Answer after the cut'
  } as const
  const read = (rows: typeof items) =>
    readBotGroupDisplayTurn(
      saved,
      createBotGroupJournalIndexer()({ items: rows, submissions }, ['room', 'next'])
    )
  const turnOf = (rows: ReturnType<typeof read>) =>
    rows.journalItems.filter((item) => item.body.kind === 'turn').map((item) => item.itemId)
  expect(turnOf(read(items))).toEqual(['turn-2'])
  expect(read(items).turn).toMatchObject({ outcome: undefined, endedAt: undefined })
  expect(withBotGroupTurnAnswer([], read(items).turn)).toMatchObject([{ timestamp: null }])
  expect(turnOf(read(chain.items))).toEqual(['turn-2'])
  expect(read(chain.items).turn.outcome).toBe('failure')
  expect(botGroupAnsweredOperation({ items, submissions }, 'turn-2')).toBe('room')
  expect(botGroupAnsweredOperation({ items, submissions }, 'turn-3')).toBe('next')
})

it('finds the turn an operation opened, whichever way its send names it', () => {
  const chain = botGroupTurnChain(['plain', 'card-send', 'steered-into', 'shared', 'taken-back'])
  const [plain, cardSend, steeredInto, shared, takenBack] = chain.submissions
  const steer = (clientMessageId: string, turnItemId: string, providerItemId: string | null) => ({
    ...plain,
    clientMessageId,
    providerItemId,
    answeredInTurn: { turnItemId, via: 'steer' as const }
  })
  const snapshot = {
    items: chain.items.map((item) => {
      if (item.body.kind !== 'turn') {
        return item.itemId === agentJournalSubmissionKey('shared')
          ? { ...item, itemId: 'provider-shared' }
          : item
      }
      const userItemId = { 'turn-3': 'provider-shared', 'turn-4': 'never-echoed' }[item.itemId]
      return userItemId ? { ...item, body: { ...item.body, userItemId } } : item
    }),
    submissions: [
      steer('steer', 'turn-2', null),
      steer('shared-steer', 'turn-3', 'provider-shared'),
      { ...plain, answeredInTurn: undefined },
      { ...cardSend, queuedMessageId: 'card', answeredInTurn: undefined },
      { ...steeredInto, answeredInTurn: undefined },
      { ...shared, providerItemId: 'provider-shared', answeredInTurn: undefined },
      {
        ...takenBack,
        dispatchState: 'rejected' as const,
        rejection: { kind: 'cancelled' }
      }
    ]
  }
  const opened = {
    plain: 'turn-0',
    card: 'turn-1',
    'steered-into': 'turn-2',
    shared: 'turn-3',
    'taken-back': 'turn-4'
  }
  const anchors = structuredAgentTurnAnchors(snapshot.items, snapshot.submissions)
  const { openers } = indexTurnTakeovers(snapshot, anchors, undefined, true)
  expect([...openers].map(([turn, send]) => [botGroupSendOperation(send), turn])).toEqual(
    Object.entries(opened)
  )
  for (const [operationId, turnItemId] of Object.entries(opened)) {
    expect(botGroupTurnOperation(snapshot, turnItemId)).toBe(operationId)
  }
})

it('uses the saved turn end time for room reply timestamps', () => {
  const endedAt = 1_790_000_000_000
  const [reply] = withBotGroupTurnAnswer([], {
    operationId: 'room',
    reply: 'Done',
    endedAt
  })
  const [legacy] = withBotGroupTurnAnswer([], {
    operationId: 'legacy-room',
    reply: 'Older reply'
  })

  expect(reply).toMatchObject({ role: 'assistant', timestamp: endedAt })
  expect(legacy).toMatchObject({ role: 'assistant', timestamp: null })
})
