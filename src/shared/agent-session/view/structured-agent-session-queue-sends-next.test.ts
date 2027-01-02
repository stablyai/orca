import { expect, it } from 'vitest'
import { agentSessionFailureFact } from '../failures/agent-session-failure'
import { AgentSessionFailureFactSchema } from '../failures/agent-session-failure-fact-schema'
import {
  agentSessionFailureSentence,
  agentSessionFailureWords
} from '../failures/agent-session-failure-words'
import { sameAgentSessionFailureFact } from '../failures/agent-session-visible-failures'
import type { AgentSessionWriteNoticePart } from '../failures/agent-session-write-notice-copy'
import type { AgentSessionQueuedMessage } from '../requests/agent-session-queued-message-wire'
import { structuredAgentSessionQueueSendsNext } from './structured-agent-session-queue-sends-next'
import {
  projectQueuedMessageCards,
  queuedAgentSwitch,
  queuedMessageCardOffersSend,
  queuedMessageReturnedNotice
} from './structured-agent-session-queued-cards'

const message = (messageId: string, position: number, targetAgent?: string) =>
  ({
    messageId,
    position,
    state: 'waiting',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: messageId }] },
    ...(targetAgent ? { targetAgent } : {})
  }) satisfies AgentSessionQueuedMessage

const switching = [message('next', 0, 'claude'), message('later', 1, 'claude')]

it('reads the queue as about to send, except for an agent switch that background tasks hold', () => {
  const held = { agent: 'codex', isWorking: false, isMonitoring: true }
  const sendsNext = (queuedMessages: AgentSessionQueuedMessage[], chat = held) =>
    structuredAgentSessionQueueSendsNext({ nextQueuedMessageId: 'next', queuedMessages }, chat)
  expect(sendsNext(switching)).toBe(false)
  expect(sendsNext(switching, { ...held, isMonitoring: false })).toBe(true)
  expect(sendsNext([message('next', 0), message('later', 1, 'antigravity')])).toBe(true)
})

it('withholds Send for a switch held by background work while allowing a turn interrupt', () => {
  const held = { chatAgent: 'codex', nextWhileMonitoring: 'next' }
  const image = { type: 'image-ref', path: 'sample.png' } as const
  const first = switching[0]
  const queue = [
    { ...first, body: { ...first.body, blocks: [...first.body.blocks, image] } },
    switching[1]
  ]
  const cards = projectQueuedMessageCards(queue, [], held)
  expect(cards.map((card) => card.messageId)).toEqual(['next', 'later'])
  expect(cards[0]).toMatchObject({ text: 'next', images: [image], switchesTo: 'claude' })
  expect(cards.map((card) => card.waitsForBackgroundTasks)).toEqual([true, undefined])
  expect(cards.map((card) => card.waitsForAgent)).toEqual([true, true])

  const offers = (session: Parameters<typeof projectQueuedMessageCards>[2]) =>
    projectQueuedMessageCards(switching, [], session).map((card) =>
      queuedMessageCardOffersSend(card, Boolean(session.agentWorking))
    )
  expect(offers(held)).toEqual([false, false])
  expect(offers({ ...held, chatAgent: 'gemini' })).toEqual([false, false])
  expect(offers({ ...held, chatAgent: 'claude' })).toEqual([true, true])
  expect(offers({ chatAgent: 'codex', agentWorking: true })).toEqual([true, false])
  expect(offers({ chatAgent: 'codex' })).toEqual([true, true])
})

it('finds an eligible queued agent switch behind a waiting card and ignores paused switches', () => {
  const behindWaiting = projectQueuedMessageCards(
    [message('waiting', 0), message('switch-next', 1, 'claude')],
    [],
    { chatAgent: 'codex' }
  )
  expect(queuedAgentSwitch(behindWaiting)).toEqual({ agent: 'claude', messageId: 'switch-next' })

  const pausedSwitch: AgentSessionQueuedMessage = {
    ...message('paused-switch', 0, 'claude'),
    paused: true
  }
  expect(
    queuedAgentSwitch(projectQueuedMessageCards([pausedSwitch], [], { chatAgent: 'codex' }))
  ).toBeNull()
  expect(
    queuedAgentSwitch(
      projectQueuedMessageCards([pausedSwitch, message('eligible-switch', 1, 'gemini')], [], {
        chatAgent: 'codex'
      })
    )
  ).toEqual({ agent: 'gemini', messageId: 'eligible-switch' })
})

function renderNoticeParts(parts: 'withdrawn' | AgentSessionWriteNoticePart[] | null): string {
  if (parts === null || parts === 'withdrawn') {
    return String(parts)
  }
  return parts
    .map((part) =>
      typeof part === 'string'
        ? part
        : 'text' in part
          ? part.text
          : 'failure' in part
            ? agentSessionFailureSentence(part.failure, part.surface, part.context)
            : ''
    )
    .join(' ')
}

it('attributes returned notSignedIn cards to the failing agent across schema round-trips and switches', () => {
  const antigravity = agentSessionFailureWords(agentSessionFailureFact('notSignedIn'), {
    surface: 'rejection',
    agentName: 'Antigravity'
  })
  const antigravityRow = agentSessionFailureWords(agentSessionFailureFact('notSignedIn'), {
    surface: 'row',
    agentName: 'Antigravity'
  })
  expect(antigravity.rejection).toMatchObject({ kind: 'notSignedIn', agent: 'antigravity' })
  expect(antigravityRow.failure).toMatchObject({ kind: 'notSignedIn', agent: 'antigravity' })

  const parsed = AgentSessionFailureFactSchema.parse(antigravity.rejection)
  expect(parsed).toMatchObject({ kind: 'notSignedIn', agent: 'antigravity' })

  const caption = renderNoticeParts(
    queuedMessageReturnedNotice(
      { returnedReason: antigravity.reason, returnedRejection: parsed },
      'Claude',
      []
    )
  )
  expect(caption).toContain('Antigravity')
  expect(caption).not.toContain('Claude')

  // Existing agent attribution is preserved; non-notSignedIn kinds stay untagged.
  expect(
    agentSessionFailureWords(
      { kind: 'notSignedIn', agent: 'codex' },
      { surface: 'rejection', agentName: 'Claude' }
    ).rejection
  ).toMatchObject({ kind: 'notSignedIn', agent: 'codex' })
  expect(
    'agent' in
      agentSessionFailureWords(agentSessionFailureFact('providerRejected'), {
        surface: 'rejection',
        agentName: 'Claude'
      }).rejection
  ).toBe(false)

  // Managed vs system login copy, CLI command agents, and custom agents stay accurate across switches.
  const cases = [
    [
      agentSessionFailureFact('notSignedIn', { account: 'managed' }),
      { agentName: 'Claude', provider: 'claude' as const },
      'Antigravity',
      "This Claude account isn't signed in. Sign in again in Claude Accounts settings."
    ],
    [
      agentSessionFailureFact('notSignedIn', { account: 'system' }),
      { agentName: 'Claude', provider: 'claude' as const },
      'Antigravity',
      "Claude isn't signed in. Run `claude auth login`, or choose an account in Claude Accounts settings."
    ],
    [
      agentSessionFailureFact('notSignedIn', { account: 'managed' }),
      { agentName: 'Codex', provider: 'codex' as const },
      'Claude',
      "This Codex account isn't signed in. Sign in again in Codex Accounts settings."
    ],
    [
      agentSessionFailureFact('notSignedIn', { account: 'system' }),
      { agentName: 'Antigravity' },
      'Claude',
      "Antigravity isn't signed in. Sign in by running `agy` on the computer running this chat, then send your message again."
    ],
    [
      agentSessionFailureFact('notSignedIn'),
      { agentName: 'Muse' },
      'Claude',
      'Sign in to Muse with `muse login` on the computer running this chat.'
    ],
    [
      agentSessionFailureFact('notSignedIn'),
      { agentName: 'CustomBot' },
      'Claude',
      'CustomBot is not signed in.'
    ]
  ] as const
  for (const [fact, origin, activeAgent, expected] of cases) {
    const built = agentSessionFailureWords(fact, { surface: 'rejection', ...origin })
    expect(
      renderNoticeParts(
        queuedMessageReturnedNotice(
          { returnedReason: built.reason, returnedRejection: built.rejection },
          activeAgent,
          []
        )
      )
    ).toBe(expected)
  }
})

it('separates notSignedIn facts by agent in sameAgentSessionFailureFact and handles legacy untagged cards safely', () => {
  const antigravity = agentSessionFailureWords(agentSessionFailureFact('notSignedIn'), {
    surface: 'rejection',
    agentName: 'Antigravity'
  }).rejection
  const claude = agentSessionFailureWords(agentSessionFailureFact('notSignedIn'), {
    surface: 'rejection',
    agentName: 'Claude',
    provider: 'claude'
  }).rejection

  expect(sameAgentSessionFailureFact(antigravity, claude)).toBe(false)
  expect(sameAgentSessionFailureFact(antigravity, { ...antigravity })).toBe(true)
  expect(sameAgentSessionFailureFact({ kind: 'notSignedIn' }, { kind: 'notSignedIn' })).toBe(true)

  // A visible Claude notSignedIn row suppresses Claude, not Antigravity.
  expect(
    queuedMessageReturnedNotice(
      { returnedReason: 'antigravity', returnedRejection: antigravity },
      'Claude',
      [claude]
    )
  ).not.toEqual(['notDoneSend'])
  expect(
    queuedMessageReturnedNotice(
      { returnedReason: 'antigravity', returnedRejection: antigravity },
      'Claude',
      [antigravity]
    )
  ).toEqual(['notDoneSend'])

  // Untagged legacy card with saved reason keeps host-authored sentence and retains legacy suppression.
  const legacyReason =
    "Claude isn't signed in. Run `claude auth login`, or choose an account in Claude Accounts settings."
  expect(
    queuedMessageReturnedNotice(
      { returnedReason: legacyReason, returnedRejection: { kind: 'notSignedIn' } },
      'Antigravity',
      []
    )
  ).toEqual([{ text: legacyReason }])
  expect(
    queuedMessageReturnedNotice(
      { returnedReason: legacyReason, returnedRejection: { kind: 'notSignedIn' } },
      'Antigravity',
      [{ kind: 'notSignedIn' }]
    )
  ).toEqual(['notDoneSend'])

  // Untagged legacy card without a saved reason uses generic sign-in wording without blaming the current agent.
  for (const returnedReason of [null, '   ']) {
    const notice = renderNoticeParts(
      queuedMessageReturnedNotice(
        { returnedReason, returnedRejection: { kind: 'notSignedIn' } },
        'Antigravity',
        []
      )
    )
    expect(notice).toBe('The agent is not signed in.')
    expect(notice).not.toContain('Antigravity')
  }

  // Non-notSignedIn returned cards stay unchanged: refused switch, targeted attachment, Stop.
  expect(
    renderNoticeParts(
      queuedMessageReturnedNotice(
        {
          returnedReason: null,
          returnedRejection: agentSessionFailureFact('agentSwitchFailed', {
            agentSwitch: { toAgent: 'codex', cause: 'unavailable' }
          })
        },
        'Claude',
        []
      )
    )
  ).toContain('Codex')
  expect(
    renderNoticeParts(
      queuedMessageReturnedNotice(
        {
          returnedReason: null,
          returnedRejection: agentSessionFailureFact('attachmentInvalid', {
            attachment: { reason: 'tooMany', limit: 4 }
          })
        },
        'Codex',
        []
      )
    )
  ).toBe('Codex accepts at most 4 images in one message, so this message was not sent.')
  expect(
    queuedMessageReturnedNotice(
      { returnedReason: null, returnedRejection: agentSessionFailureFact('cancelled') },
      'Claude',
      []
    )
  ).toBe('withdrawn')
})
