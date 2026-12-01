import { describe, expect, it } from 'vitest'
import type { QueuedMessageCard } from '../../../agent-session/view/structured-agent-session-queued-cards'
import {
  armJustQueuedEnterState,
  createJustQueuedEnterMachineState,
  didComposerInvalidateJustQueuedEnter,
  invalidateJustQueuedEnterState,
  reconcileJustQueuedEnterState,
  steerableJustQueuedMessageId,
  type JustQueuedEnterComposerSnapshot,
  type JustQueuedEnterSessionState
} from './native-chat-just-queued-enter-steer'

function card(
  messageId: string,
  position: number,
  overrides: Partial<QueuedMessageCard> = {}
): QueuedMessageCard {
  return {
    messageId,
    position,
    text: `Message ${messageId}`,
    state: 'waiting',
    hold: 'turn',
    ...overrides
  }
}

function sessionState(
  overrides: Partial<JustQueuedEnterSessionState> = {}
): JustQueuedEnterSessionState {
  return {
    sessionId: 'session-1',
    chatActive: true,
    queueCapable: true,
    isWorking: true,
    stopping: false,
    steerHeld: false,
    editingMessageId: undefined,
    queuePending: false,
    reorderPending: false,
    cards: [],
    pendingQueuedIds: new Set(),
    isMessageActionInFlight: () => false,
    ...overrides
  }
}

function snapshot(
  overrides: Partial<JustQueuedEnterComposerSnapshot> = {}
): JustQueuedEnterComposerSnapshot {
  return {
    scopeKey: 'scope-1',
    draft: '',
    imageIds: '',
    blocked: false,
    ...overrides
  }
}

describe('just-queued enter steer state machine', () => {
  it('tracks only the newly queued message across sending, recorded ack, and publication behind older cards', () => {
    const older = card('m0', 1)
    const sendingState = sessionState({
      cards: [older, card('m1', Number.MAX_SAFE_INTEGER, { hold: 'sending' })],
      pendingQueuedIds: new Set(['m1'])
    })

    const begun = invalidateJustQueuedEnterState(createJustQueuedEnterMachineState('session-1'))
    const armed = armJustQueuedEnterState(begun, 'm1', begun.generation, sendingState)
    expect(armed).toEqual({
      generation: 1,
      sessionId: 'session-1',
      target: { messageId: 'm1', contentKey: null, position: null }
    })
    expect(steerableJustQueuedMessageId(armed, sendingState)).toBeNull()

    // 1-frame gap after RPC ack ('recorded') before journal publication: pendingQueuedIds keeps it armed.
    const ackedState = sessionState({ cards: [older], pendingQueuedIds: new Set(['m1']) })
    const afterAck = reconcileJustQueuedEnterState(armed, ackedState)
    expect(afterAck).toBe(armed)
    expect(steerableJustQueuedMessageId(afterAck, ackedState)).toBeNull()

    // Published behind m0: steers m1 specifically, never m0.
    const publishedState = sessionState({
      cards: [older, card('m1', 2, { text: 'follow-up' })]
    })
    const reconciled = reconcileJustQueuedEnterState(afterAck, publishedState)
    expect(reconciled).toEqual({
      generation: 1,
      sessionId: 'session-1',
      target: { messageId: 'm1', contentKey: '["follow-up",null]', position: 2 }
    })
    expect(steerableJustQueuedMessageId(reconciled, publishedState)).toBe('m1')

    const consumed = invalidateJustQueuedEnterState(reconciled)
    expect(consumed.target).toBeNull()
    expect(consumed.generation).toBe(2)
    expect(steerableJustQueuedMessageId(consumed, publishedState)).toBeNull()
  })

  it('rejects delayed arming after edit back to empty, session switch, or tab hide', () => {
    const publishedState = sessionState({
      cards: [card('m0', 1), card('m1', 2, { text: 'follow-up' })]
    })
    const sendingState = sessionState({
      cards: [card('m1', Number.MAX_SAFE_INTEGER, { hold: 'sending' })],
      pendingQueuedIds: new Set(['m1'])
    })

    const begun = invalidateJustQueuedEnterState(createJustQueuedEnterMachineState('session-1'))
    const edited = invalidateJustQueuedEnterState(invalidateJustQueuedEnterState(begun))
    expect(
      armJustQueuedEnterState(edited, 'm1', begun.generation, publishedState).target
    ).toBeNull()

    const switchedBack = reconcileJustQueuedEnterState(
      reconcileJustQueuedEnterState(
        begun,
        sessionState({ ...sendingState, sessionId: 'session-2' })
      ),
      publishedState
    )
    expect(
      armJustQueuedEnterState(switchedBack, 'm1', begun.generation, publishedState).target
    ).toBeNull()

    const refocused = reconcileJustQueuedEnterState(
      reconcileJustQueuedEnterState(begun, sessionState({ ...sendingState, chatActive: false })),
      publishedState
    )
    expect(
      armJustQueuedEnterState(refocused, 'm1', begun.generation, publishedState).target
    ).toBeNull()
  })

  it('prevents an older slow RPC from overwriting a newer send generation', () => {
    const publishedState = sessionState({
      cards: [card('m1', 1, { text: 'first' }), card('m2', 2, { text: 'second' })]
    })
    const sendA = invalidateJustQueuedEnterState(createJustQueuedEnterMachineState('session-1'))
    const sendB = invalidateJustQueuedEnterState(sendA)
    const armedB = armJustQueuedEnterState(sendB, 'm2', sendB.generation, publishedState)
    expect(steerableJustQueuedMessageId(armedB, publishedState)).toBe('m2')

    const afterLateSendA = armJustQueuedEnterState(armedB, 'm1', sendA.generation, publishedState)
    expect(afterLateSendA).toBe(armedB)
    expect(steerableJustQueuedMessageId(afterLateSendA, publishedState)).toBe('m2')
  })

  it('disarms and bumps generation if the pending send settles unqueued or state invalidates', () => {
    const sendingState = sessionState({
      cards: [card('m1', Number.MAX_SAFE_INTEGER, { hold: 'sending' })],
      pendingQueuedIds: new Set(['m1'])
    })
    const begun = invalidateJustQueuedEnterState(createJustQueuedEnterMachineState('session-1'))
    const armedSending = armJustQueuedEnterState(begun, 'm1', begun.generation, sendingState)
    const settled = reconcileJustQueuedEnterState(armedSending, sessionState())
    expect(settled.target).toBeNull()
    expect(settled.generation).toBeGreaterThan(armedSending.generation)

    const published = sessionState({ cards: [card('m0', 1), card('m1', 2, { text: 'hello' })] })
    const armed = armJustQueuedEnterState(begun, 'm1', begun.generation, published)

    const invalidatingStates: JustQueuedEnterSessionState[] = [
      sessionState({ ...published, sessionId: 'session-2' }),
      sessionState({ ...published, chatActive: false }),
      sessionState({ cards: [card('m0', 1)] }),
      sessionState({ ...published, editingMessageId: 'm1' }),
      sessionState({ cards: [card('m0', 1), card('m1', 2, { text: 'edited remotely' })] }),
      sessionState({
        cards: [
          card('m0', 1),
          card('m1', 2, { text: 'hello', images: [{ type: 'image-ref', path: '/tmp/a.png' }] })
        ]
      }),
      sessionState({ ...published, reorderPending: true }),
      sessionState({ cards: [card('m1', 1, { text: 'hello' }), card('m0', 2)] }),
      sessionState({ ...published, queueCapable: false }),
      sessionState({ ...published, isWorking: false }),
      sessionState({ ...published, stopping: true }),
      sessionState({ ...published, steerHeld: true }),
      sessionState({ ...published, queuePending: true }),
      sessionState({ ...published, isMessageActionInFlight: (id) => id === 'm1' }),
      sessionState({ cards: [card('m0', 1), card('m1', 2, { text: 'hello', hold: 'paused' })] }),
      sessionState({
        cards: [
          card('m0', 1),
          card('m1', 2, { text: 'hello', state: 'returned', hold: 'returned' })
        ]
      }),
      sessionState({
        cards: [card('m0', 1), card('m1', 2, { text: 'hello', command: true, waitsForAgent: true })]
      })
    ]

    for (const next of invalidatingStates) {
      const reconciled = reconcileJustQueuedEnterState(armed, next)
      expect(reconciled.target).toBeNull()
      expect(reconciled.generation).toBeGreaterThan(armed.generation)
    }

    expect(
      armJustQueuedEnterState(
        begun,
        'm1',
        begun.generation,
        sessionState({ cards: [card('m1', 1, { command: true, waitsForAgent: true })] })
      ).target
    ).toBeNull()
    expect(armJustQueuedEnterState(begun, '', begun.generation, sessionState()).target).toBeNull()
  })

  it('detects invalidating composer snapshot transitions while ignoring send-time clearing to empty', () => {
    const submitted = snapshot({ draft: 'follow up', imageIds: 'img-1' })
    const draftOnlyCleared = snapshot({ draft: '', imageIds: 'img-1' })
    const empty = snapshot()

    expect(didComposerInvalidateJustQueuedEnter(submitted, empty)).toBe(false)
    expect(didComposerInvalidateJustQueuedEnter(submitted, draftOnlyCleared)).toBe(false)
    expect(didComposerInvalidateJustQueuedEnter(draftOnlyCleared, empty)).toBe(false)

    expect(didComposerInvalidateJustQueuedEnter(empty, snapshot({ draft: 'x' }))).toBe(true)
    expect(
      didComposerInvalidateJustQueuedEnter(
        submitted,
        snapshot({ draft: 'follow up!', imageIds: 'img-1' })
      )
    ).toBe(true)
    expect(
      didComposerInvalidateJustQueuedEnter(
        submitted,
        snapshot({ draft: 'follow up', imageIds: 'img-1\0img-2' })
      )
    ).toBe(true)
    expect(didComposerInvalidateJustQueuedEnter(empty, snapshot({ scopeKey: 'scope-2' }))).toBe(
      true
    )
    expect(didComposerInvalidateJustQueuedEnter(empty, snapshot({ blocked: true }))).toBe(true)
  })
})
