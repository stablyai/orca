import { describe, expect, it } from 'vitest'
import type { QueuedMessageCard } from '../../../agent-session/view/structured-agent-session-queued-cards'
import {
  armJustQueuedEnterTarget,
  isComposerEmptyForJustQueuedEnter,
  isPlainJustQueuedEnterKey,
  reconcileJustQueuedEnterTarget,
  steerableJustQueuedMessageId,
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

function composerState(
  overrides: Partial<Parameters<typeof isComposerEmptyForJustQueuedEnter>[0]> = {}
): Parameters<typeof isComposerEmptyForJustQueuedEnter>[0] {
  return {
    draft: '',
    hasAttachments: false,
    pickerOpen: false,
    editSessionActive: false,
    goalModeActive: false,
    launchPromptActive: false,
    disabled: false,
    isDictating: false,
    ...overrides
  }
}

function enterKey(
  overrides: Partial<Parameters<typeof isPlainJustQueuedEnterKey>[0]> = {}
): Parameters<typeof isPlainJustQueuedEnterKey>[0] {
  return {
    key: 'Enter',
    shiftKey: false,
    altKey: false,
    metaKey: false,
    ctrlKey: false,
    repeat: false,
    isComposing: false,
    keyCode: 13,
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

    const armed = armJustQueuedEnterTarget('m1', sendingState)
    expect(armed).toEqual({
      sessionId: 'session-1',
      messageId: 'm1',
      contentKey: null,
      position: null
    })
    // Still sending: cannot steer yet, stays armed.
    expect(steerableJustQueuedMessageId(armed, sendingState)).toBeNull()

    // 1-frame gap after RPC ack ('recorded') before journal publication: pendingQueuedIds keeps it armed.
    const ackedState = sessionState({
      cards: [older],
      pendingQueuedIds: new Set(['m1'])
    })
    const afterAck = reconcileJustQueuedEnterTarget(armed, ackedState)
    expect(afterAck).toEqual(armed)
    expect(steerableJustQueuedMessageId(afterAck, ackedState)).toBeNull()

    // Published behind m0: steers m1 specifically, never m0.
    const publishedState = sessionState({
      cards: [older, card('m1', 2, { text: 'follow-up' })]
    })
    const reconciled = reconcileJustQueuedEnterTarget(afterAck, publishedState)
    expect(reconciled).toEqual({
      sessionId: 'session-1',
      messageId: 'm1',
      contentKey: '["follow-up",null]',
      position: 2
    })
    expect(steerableJustQueuedMessageId(reconciled, publishedState)).toBe('m1')

    // Once consumed/cleared, a second Enter cannot fire on m0 or m1.
    expect(steerableJustQueuedMessageId(null, publishedState)).toBeNull()
  })

  it('disarms if the pending send settles without becoming a queued card', () => {
    const sendingState = sessionState({
      cards: [card('m1', Number.MAX_SAFE_INTEGER, { hold: 'sending' })],
      pendingQueuedIds: new Set(['m1'])
    })
    const armed = armJustQueuedEnterTarget('m1', sendingState)
    expect(armed).not.toBeNull()

    // E.g. admitted immediately into the turn or rejected back to composer: gone from both cards and pendingQueuedIds.
    const settledState = sessionState({
      cards: [],
      pendingQueuedIds: new Set()
    })
    expect(reconcileJustQueuedEnterTarget(armed, settledState)).toBeNull()
    expect(steerableJustQueuedMessageId(armed, settledState)).toBeNull()
  })

  it('disarms on chat switch, backgrounding, removal, edit, reorder, or unavailable host/card states', () => {
    const published = sessionState({
      cards: [card('m0', 1), card('m1', 2, { text: 'hello' })]
    })
    const target = armJustQueuedEnterTarget('m1', published)
    expect(target).not.toBeNull()

    // Chat switch or tab/split inactive
    expect(
      reconcileJustQueuedEnterTarget(target, sessionState({ ...published, sessionId: 'session-2' }))
    ).toBeNull()
    expect(
      reconcileJustQueuedEnterTarget(target, sessionState({ ...published, chatActive: false }))
    ).toBeNull()

    // Already sent / steered / cancelled / removed
    expect(
      reconcileJustQueuedEnterTarget(target, sessionState({ cards: [card('m0', 1)] }))
    ).toBeNull()

    // Local or remote edit
    expect(
      reconcileJustQueuedEnterTarget(target, sessionState({ ...published, editingMessageId: 'm1' }))
    ).toBeNull()
    expect(
      reconcileJustQueuedEnterTarget(
        target,
        sessionState({ cards: [card('m0', 1), card('m1', 2, { text: 'edited remotely' })] })
      )
    ).toBeNull()
    expect(
      reconcileJustQueuedEnterTarget(
        target,
        sessionState({
          cards: [
            card('m0', 1),
            card('m1', 2, {
              text: 'hello',
              images: [{ type: 'image-ref', path: '/tmp/a.png' }]
            })
          ]
        })
      )
    ).toBeNull()

    // Local or remote reorder
    expect(
      reconcileJustQueuedEnterTarget(target, sessionState({ ...published, reorderPending: true }))
    ).toBeNull()
    expect(
      reconcileJustQueuedEnterTarget(
        target,
        sessionState({ cards: [card('m1', 1, { text: 'hello' }), card('m0', 2)] })
      )
    ).toBeNull()

    // Host / session / action unavailability
    expect(
      reconcileJustQueuedEnterTarget(target, sessionState({ ...published, queueCapable: false }))
    ).toBeNull()
    expect(
      reconcileJustQueuedEnterTarget(target, sessionState({ ...published, isWorking: false }))
    ).toBeNull()
    expect(
      reconcileJustQueuedEnterTarget(target, sessionState({ ...published, stopping: true }))
    ).toBeNull()
    expect(
      reconcileJustQueuedEnterTarget(target, sessionState({ ...published, steerHeld: true }))
    ).toBeNull()
    expect(
      reconcileJustQueuedEnterTarget(target, sessionState({ ...published, queuePending: true }))
    ).toBeNull()
    expect(
      reconcileJustQueuedEnterTarget(
        target,
        sessionState({ ...published, isMessageActionInFlight: (id) => id === 'm1' })
      )
    ).toBeNull()

    // Non-steerable card states
    expect(
      reconcileJustQueuedEnterTarget(
        target,
        sessionState({ cards: [card('m0', 1), card('m1', 2, { text: 'hello', hold: 'paused' })] })
      )
    ).toBeNull()
    expect(
      reconcileJustQueuedEnterTarget(
        target,
        sessionState({
          cards: [
            card('m0', 1),
            card('m1', 2, { text: 'hello', state: 'returned', hold: 'returned' })
          ]
        })
      )
    ).toBeNull()
    expect(
      reconcileJustQueuedEnterTarget(
        target,
        sessionState({
          cards: [
            card('m0', 1),
            card('m1', 2, { text: 'hello', command: true, waitsForAgent: true })
          ]
        })
      )
    ).toBeNull()
  })

  it('rejects arming if the card is already non-steerable or session cannot steer', () => {
    expect(
      armJustQueuedEnterTarget(
        'm1',
        sessionState({
          cards: [card('m1', 1, { command: true, waitsForAgent: true })]
        })
      )
    ).toBeNull()
    expect(armJustQueuedEnterTarget('m1', sessionState({ isWorking: false }))).toBeNull()
    expect(armJustQueuedEnterTarget('m1', sessionState({ queueCapable: false }))).toBeNull()
    expect(armJustQueuedEnterTarget('', sessionState())).toBeNull()
  })

  it('requires a strictly empty composer without attachments, popovers, dictation, or special modes', () => {
    expect(isComposerEmptyForJustQueuedEnter(composerState())).toBe(true)
    expect(isComposerEmptyForJustQueuedEnter(composerState({ draft: ' ' }))).toBe(false)
    expect(isComposerEmptyForJustQueuedEnter(composerState({ draft: 'follow up' }))).toBe(false)
    expect(isComposerEmptyForJustQueuedEnter(composerState({ hasAttachments: true }))).toBe(false)
    expect(isComposerEmptyForJustQueuedEnter(composerState({ pickerOpen: true }))).toBe(false)
    expect(isComposerEmptyForJustQueuedEnter(composerState({ editSessionActive: true }))).toBe(
      false
    )
    expect(isComposerEmptyForJustQueuedEnter(composerState({ goalModeActive: true }))).toBe(false)
    expect(isComposerEmptyForJustQueuedEnter(composerState({ launchPromptActive: true }))).toBe(
      false
    )
    expect(isComposerEmptyForJustQueuedEnter(composerState({ disabled: true }))).toBe(false)
    expect(isComposerEmptyForJustQueuedEnter(composerState({ isDictating: true }))).toBe(false)
  })

  it('allows only unmodified non-repeating Enter outside IME composition', () => {
    expect(isPlainJustQueuedEnterKey(enterKey())).toBe(true)
    expect(isPlainJustQueuedEnterKey(enterKey({ shiftKey: true }))).toBe(false)
    expect(isPlainJustQueuedEnterKey(enterKey({ altKey: true }))).toBe(false)
    expect(isPlainJustQueuedEnterKey(enterKey({ metaKey: true }))).toBe(false)
    expect(isPlainJustQueuedEnterKey(enterKey({ ctrlKey: true }))).toBe(false)
    expect(isPlainJustQueuedEnterKey(enterKey({ repeat: true }))).toBe(false)
    expect(isPlainJustQueuedEnterKey(enterKey({ isComposing: true }))).toBe(false)
    expect(isPlainJustQueuedEnterKey(enterKey({ keyCode: 229 }))).toBe(false)
    expect(isPlainJustQueuedEnterKey(enterKey({ key: 'Tab' }))).toBe(false)
  })
})
