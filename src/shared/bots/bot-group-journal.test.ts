import { expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../agent-session/journal/agent-session-journal-item-key'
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
