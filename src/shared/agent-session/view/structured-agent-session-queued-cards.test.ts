import { expect, it } from 'vitest'
import type { AgentSessionQueuedMessage } from '../requests/agent-session-queued-message-wire'
import {
  headSendableQueuedMessageCard,
  projectQueuedMessageCards,
  queuedMessageCardOffersSend,
  queuedAgentSwitch,
  queuedMessageCardSteers
} from './structured-agent-session-queued-cards'
import { queuePauseHoldsMessage } from './queue-pause-holds-message'
import { queuedMessageCardSendNowAction } from './queued-message-send-now-action'

function message(
  messageId: string,
  position: number,
  targetAgent?: AgentSessionQueuedMessage['targetAgent'],
  extra: Partial<AgentSessionQueuedMessage> = {}
): AgentSessionQueuedMessage {
  return {
    messageId,
    position,
    state: 'waiting',
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: messageId }]
    },
    ...(targetAgent ? { targetAgent } : {}),
    ...extra
  }
}

it('projects switchesTo across queued cards, keeps same-agent cards steerable after an earlier switch, and finds the first queued switch', () => {
  const cards = projectQueuedMessageCards(
    [message('m1', 0), message('m2', 1, 'codex'), message('m3', 2, 'claude')],
    [],
    { chatAgent: 'claude', agentWorking: true }
  )

  expect(cards.map((card) => card.switchesTo)).toEqual([undefined, 'codex', 'claude'])
  expect(cards.map((card) => card.targetsOtherAgent)).toEqual([undefined, true, undefined])
  expect(cards.map((card) => queuedMessageCardSteers(card))).toEqual([true, false, true])
  // The pick waits behind the card ahead of it, so it offers no interrupt.
  expect(cards.map((card) => card.waitsForAgent)).toEqual([undefined, true, undefined])
  expect(queuedMessageCardSendNowAction(cards[1]!, true, false)).toBe('interrupt')
  expect(queuedMessageCardSendNowAction(cards[2]!, true, false)).toBe('steer')
  expect(queuedMessageCardSendNowAction(cards[2]!, true, true)).toBe('interrupt')
  expect(queuedAgentSwitch(cards)).toEqual({ agent: 'codex', messageId: 'm2' })
})

it('never steers consecutive cross-agent cards targeting the same other agent; they interrupt', () => {
  const cards = projectQueuedMessageCards(
    [message('m1', 0, 'codex'), message('m2', 1, 'codex')],
    [],
    { chatAgent: 'claude', agentWorking: true }
  )

  expect(cards.map((card) => card.switchesTo)).toEqual(['codex', undefined])
  expect(cards.map((card) => card.targetsOtherAgent)).toEqual([true, true])
  expect(cards.map((card) => card.waitsForAgent)).toEqual([undefined, true])
  expect(cards.map((card) => queuedMessageCardSteers(card))).toEqual([false, false])
  expect(queuedMessageCardSendNowAction(cards[1]!, true, false)).toBe('interrupt')
  expect(queuedMessageCardSendNowAction(cards[1]!, true, true)).toBe('interrupt')
  expect(queuedMessageCardSendNowAction(cards[1]!, false, false)).toBe('send')
})

it('offers Interrupt & send only on a pick that goes next, counting work drawn outside the queue', () => {
  const working = { chatAgent: 'claude', agentWorking: true }
  const alone = projectQueuedMessageCards([message('m1', 0, 'codex')], [], working)
  expect(alone.map((card) => card.waitsForAgent)).toEqual([undefined])
  // An agent that can't end just its turn gets no Interrupt & send; the card goes when it ends.
  const noInterrupt = projectQueuedMessageCards([message('m1', 0, 'codex')], [], {
    chatAgent: 'gemini',
    agentWorking: true
  })
  expect(noInterrupt.map((card) => card.waitsForAgent)).toEqual([true])
  // An answer Orca sends goes first though it draws no card, so the pick behind it waits.
  const answer = message('a1', 0, undefined, {
    body: {
      kind: 'message',
      role: 'user',
      origin: 'card-answer',
      blocks: [{ type: 'text', text: 'yes' }]
    }
  })
  const behindAnswer = projectQueuedMessageCards([answer, message('m1', 1, 'codex')], [], working)
  expect(behindAnswer.map((card) => [card.messageId, card.waitsForAgent])).toEqual([['m1', true]])
})

it('does not let returned or paused cards advance the agent cursor or determine queuedAgentSwitch', () => {
  const sameTargetAfterReturned = projectQueuedMessageCards(
    [message('m1', 0, 'codex', { state: 'returned' }), message('m2', 1, 'codex')],
    [],
    { chatAgent: 'claude', agentWorking: true }
  )
  expect(sameTargetAfterReturned.map((card) => card.switchesTo)).toEqual(['codex', 'codex'])
  expect(queuedAgentSwitch(sameTargetAfterReturned)).toEqual({ agent: 'codex', messageId: 'm2' })
  // A returned pick is not next, so it offers no send meanwhile; the waiting pick after it is.
  expect(sameTargetAfterReturned.map((card) => card.waitsForAgent)).toEqual([true, undefined])

  const activeAgentAfterReturned = projectQueuedMessageCards(
    [message('m1', 0, 'codex', { state: 'returned' }), message('m2', 1, 'claude')],
    [],
    { chatAgent: 'claude', agentWorking: true }
  )
  expect(activeAgentAfterReturned.map((card) => card.switchesTo)).toEqual(['codex', undefined])
  expect(queuedMessageCardSteers(activeAgentAfterReturned[1]!)).toBe(true)
  expect(queuedAgentSwitch(activeAgentAfterReturned)).toBeNull()

  const eligibleAfterPaused = projectQueuedMessageCards(
    [message('m1', 0, 'codex', { paused: true }), message('m2', 1, 'antigravity')],
    [],
    { chatAgent: 'claude', agentWorking: true }
  )
  expect(queuedAgentSwitch(eligibleAfterPaused)).toEqual({ agent: 'antigravity', messageId: 'm2' })

  const onlyPausedSwitch = projectQueuedMessageCards(
    [message('m1', 0, 'codex', { paused: true })],
    [],
    { chatAgent: 'claude', agentWorking: true }
  )
  expect(queuedAgentSwitch(onlyPausedSwitch)).toBeNull()
})

it('offers Interrupt & send on busy cross-agent cards while keeping idle Send and same-agent switch cards working', () => {
  const crossAgentCard = { hold: 'turn' as const, targetsOtherAgent: true as const }
  expect(queuedMessageCardSendNowAction(crossAgentCard, true, false)).toBe('interrupt')
  expect(queuedMessageCardSendNowAction(crossAgentCard, true, true)).toBe('interrupt')
  expect(queuedMessageCardSendNowAction(crossAgentCard, false, false)).toBe('send')

  const sameAgentAfterSwitch = { hold: 'turn' as const, switchesTo: 'claude' }
  expect(queuedMessageCardSendNowAction(sameAgentAfterSwitch, true, false)).toBe('steer')
  expect(queuedMessageCardSendNowAction(sameAgentAfterSwitch, true, true)).toBe('interrupt')
})

it('keeps personal steers and follow-ups in the paused queue while a wake is working', () => {
  const cards = projectQueuedMessageCards(
    [
      message('stopped draft', 0, undefined, { queuePaused: true }),
      message('new steer', 1, undefined, { steers: true, queuePaused: false }),
      message('new follow-up', 2, undefined, { queuePaused: false })
    ],
    [],
    { agentWorking: true, queuePaused: true, steersInTranscript: true }
  )

  expect(cards.map(({ messageId, hold }) => [messageId, hold])).toEqual([
    ['stopped draft', 'queue-paused'],
    ['new steer', 'queue-paused'],
    ['new follow-up', 'queue-paused']
  ])
})

it('marks Hermes messages ineligible for /steer as interrupting and gates busy head sends', () => {
  const text = { type: 'text' as const, text: 'Follow up' }
  const image = { type: 'image-ref' as const, path: 'photo.png' }
  const drafts = [
    [text],
    [image],
    [text, image],
    [text, text],
    [{ ...text, text: '\u0085 /help' }],
    [{ ...text, text: '  ' }]
  ].map((blocks, index) => {
    const draft = message(String(index), index)
    return { ...draft, body: { ...draft.body, blocks } }
  })
  const actions = (chatAgent: string, working: boolean) =>
    projectQueuedMessageCards(drafts, [], { chatAgent, agentWorking: working }).map((card) =>
      queuedMessageCardSendNowAction(card, working, false)
    )
  expect(actions('hermes', true)).toEqual([
    'steer',
    'interrupt',
    'interrupt',
    'interrupt',
    'interrupt',
    'interrupt'
  ])
  expect(actions('hermes', false)).toEqual(['send', 'send', 'send', 'send', 'send', 'send'])
  expect(actions('codex', true)).toEqual(['steer', 'steer', 'steer', 'steer', 'steer', 'steer'])

  // Paused Hermes image head can be sent via shortcut while idle, never while working, and never skipped.
  const pausedCards = projectQueuedMessageCards(
    [
      { ...drafts[1]!, position: 0 },
      { ...drafts[0]!, position: 1 }
    ],
    [],
    {
      chatAgent: 'hermes',
      queuePaused: true
    }
  )
  const imageHead = pausedCards[0]!
  expect(queuedMessageCardSteers(imageHead)).toBe(false)
  expect(headSendableQueuedMessageCard(pausedCards, false)).toBe(imageHead)
  expect(headSendableQueuedMessageCard(pausedCards, true, false)).toBeNull()
  expect(headSendableQueuedMessageCard(pausedCards, true, true)).toBe(imageHead)
  expect(headSendableQueuedMessageCard(pausedCards.slice(1), true, false)).toBe(pausedCards[1])
  for (const blocked of [
    { command: true },
    { targetsOtherAgent: true },
    { hold: 'paused' },
    { hold: 'returned' }
  ] as const) {
    expect(
      headSendableQueuedMessageCard([{ ...imageHead, ...blocked }, pausedCards[1]!], false)
    ).toBeNull()
  }
})

it('keeps a waiting automation run out of the tray and shows it, as its automation that sends only while the agent is idle, only when held', () => {
  const run = (extra: Partial<AgentSessionQueuedMessage> = {}): AgentSessionQueuedMessage =>
    message('run', 1, undefined, {
      body: {
        kind: 'message',
        role: 'user',
        origin: 'automation-run',
        automationRun: {
          runId: 'r1',
          automation: {
            id: 'a1',
            name: 'Watch PR',
            enabled: true,
            nextRunAt: 0,
            updatedAt: 0,
            dtstart: 0,
            rrule: '',
            workspaceId: null
          },
          trigger: 'scheduled',
          instructionsLength: 3
        },
        blocks: [{ type: 'text', text: 'run' }]
      },
      ...extra
    })
  const working = { chatAgent: 'claude', agentWorking: true }
  const waiting = projectQueuedMessageCards(
    [message('m1', 0), run(), message('m2', 2)],
    [],
    working
  )
  expect(waiting.map((card) => card.messageId)).toEqual(['m1', 'm2'])
  const paused = { ...working, queuePaused: true }
  // A wake the queue pause doesn't block runs on its own; an older host's card omits the flag.
  expect(
    projectQueuedMessageCards([run({ unattended: true, queuePaused: false })], [], paused)
  ).toEqual([])
  for (const held of [
    run({ paused: true }),
    run({ state: 'returned' }),
    run({ unattended: true, queuePaused: true }),
    run({ unattended: true })
  ] satisfies AgentSessionQueuedMessage[]) {
    const queuePaused = held.state === 'waiting' && !held.paused
    const [card] = projectQueuedMessageCards([held], [], { ...working, queuePaused })
    expect([card?.automationRun, card?.displayText]).toEqual([true, 'Watch PR'])
    expect(card?.hold).toBe(queuePaused ? 'queue-paused' : held.paused ? 'paused' : 'returned')
    // Its Send starts its own turn, so it shows only while the agent is idle, never into a running turn.
    expect(queuedMessageCardOffersSend(card!, false)).toBe(true)
    expect(queuedMessageCardOffersSend(card!, true)).toBe(false)
    expect(headSendableQueuedMessageCard([card!], true, true)).toBeNull()
  }
})

it('holds only the messages the host says its pause holds, and all of them on an older host', () => {
  const pause = { reason: 'restarted' } as const
  const messages = [
    message('before', 0, undefined, { queuePaused: true }),
    message('after', 1, undefined, { queuePaused: false }),
    message('older-host', 2)
  ]
  expect(
    ['before', 'after', 'older-host', 'gone'].map((id) =>
      queuePauseHoldsMessage(messages, pause, id)
    )
  ).toEqual([true, false, true, false])
  expect(queuePauseHoldsMessage(messages, null, 'before')).toBe(false)
})
