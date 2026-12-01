import {
  queuedMessageCardSteers,
  type QueuedMessageCard
} from '../../../agent-session/view/structured-agent-session-queued-cards'

type JustQueuedEnterCard = Pick<
  QueuedMessageCard,
  'messageId' | 'position' | 'text' | 'images' | 'hold' | 'command' | 'waitsForAgent'
>

type JustQueuedEnterKeyInput = {
  readonly key: string
  readonly shiftKey: boolean
  readonly altKey: boolean
  readonly metaKey: boolean
  readonly ctrlKey: boolean
  readonly repeat: boolean
  readonly isComposing: boolean
  readonly keyCode: number
}

type JustQueuedEnterComposerInput = {
  readonly draft: string
  readonly hasAttachments: boolean
  readonly pickerOpen: boolean
  readonly editSessionActive: boolean
  readonly goalModeActive: boolean
  readonly launchPromptActive: boolean
  readonly disabled: boolean
  readonly isDictating: boolean
}

export type JustQueuedEnterTarget = {
  readonly sessionId: string
  readonly messageId: string
  /** Snapshot of the published card's body once seen; null while the send is still settling. */
  readonly contentKey: string | null
  readonly position: number | null
}

export type JustQueuedEnterSessionState = {
  readonly sessionId: string
  readonly chatActive: boolean
  readonly queueCapable: boolean
  readonly isWorking: boolean
  readonly stopping: boolean
  readonly steerHeld: boolean
  readonly editingMessageId: string | undefined
  readonly queuePending: boolean
  readonly reorderPending: boolean
  readonly cards: readonly JustQueuedEnterCard[]
  readonly pendingQueuedIds: ReadonlySet<string>
  readonly isMessageActionInFlight: (messageId: string) => boolean
}

function isPublishedSteerableCard(card: JustQueuedEnterCard): boolean {
  return card.hold !== 'sending' && !card.waitsForAgent && queuedMessageCardSteers(card)
}

function queuedCardContentKey(card: Pick<JustQueuedEnterCard, 'text' | 'images'>): string {
  return JSON.stringify([card.text, card.images ?? null])
}

function canSessionSteerJustQueued(state: JustQueuedEnterSessionState): boolean {
  return (
    state.sessionId !== '' &&
    state.chatActive &&
    state.queueCapable &&
    state.isWorking &&
    !state.stopping &&
    !state.steerHeld &&
    state.editingMessageId === undefined &&
    !state.queuePending &&
    !state.reorderPending
  )
}

/** True only for an unmodified, non-repeating Enter outside IME composition. */
export function isPlainJustQueuedEnterKey(key: JustQueuedEnterKeyInput): boolean {
  return (
    key.key === 'Enter' &&
    !key.shiftKey &&
    !key.altKey &&
    !key.metaKey &&
    !key.ctrlKey &&
    !key.repeat &&
    !key.isComposing &&
    key.keyCode !== 229
  )
}

/** Strict empty check: even whitespace or pending attachments keep Enter on normal submission. */
export function isComposerEmptyForJustQueuedEnter(composer: JustQueuedEnterComposerInput): boolean {
  return (
    composer.draft === '' &&
    !composer.hasAttachments &&
    !composer.pickerOpen &&
    !composer.editSessionActive &&
    !composer.goalModeActive &&
    !composer.launchPromptActive &&
    !composer.disabled &&
    !composer.isDictating
  )
}

/** Arm the just-queued message ID for one immediate Enter-to-steer follow-up in the active session. */
export function armJustQueuedEnterTarget(
  messageId: string,
  state: JustQueuedEnterSessionState
): JustQueuedEnterTarget | null {
  if (
    messageId === '' ||
    !canSessionSteerJustQueued(state) ||
    state.isMessageActionInFlight(messageId)
  ) {
    return null
  }
  const card = state.cards.find((candidate) => candidate.messageId === messageId)
  if (card && card.hold !== 'sending') {
    if (!isPublishedSteerableCard(card)) {
      return null
    }
    return {
      sessionId: state.sessionId,
      messageId,
      contentKey: queuedCardContentKey(card),
      position: card.position
    }
  }
  return {
    sessionId: state.sessionId,
    messageId,
    contentKey: null,
    position: null
  }
}

/** Keep the armed target only while it still belongs to the same unedited, unmoved, steerable queued message. */
export function reconcileJustQueuedEnterTarget(
  target: JustQueuedEnterTarget | null,
  state: JustQueuedEnterSessionState
): JustQueuedEnterTarget | null {
  if (
    target === null ||
    target.sessionId !== state.sessionId ||
    !canSessionSteerJustQueued(state) ||
    state.isMessageActionInFlight(target.messageId)
  ) {
    return null
  }
  const card = state.cards.find((candidate) => candidate.messageId === target.messageId)
  if (!card) {
    // Bridge the 1-frame window after RPC ack ('recorded') before the journal stream publishes the card.
    return target.contentKey === null && state.pendingQueuedIds.has(target.messageId)
      ? target
      : null
  }
  if (card.hold === 'sending') {
    return target.contentKey === null ? target : null
  }
  if (!isPublishedSteerableCard(card)) {
    return null
  }
  const contentKey = queuedCardContentKey(card)
  if (target.contentKey === null) {
    return {
      ...target,
      contentKey,
      position: card.position
    }
  }
  if (target.contentKey !== contentKey || target.position !== card.position) {
    return null
  }
  return target
}

/** Return the target message ID only once published as a steerable card in the active session. */
export function steerableJustQueuedMessageId(
  target: JustQueuedEnterTarget | null,
  state: JustQueuedEnterSessionState
): string | null {
  const reconciled = reconcileJustQueuedEnterTarget(target, state)
  if (!reconciled) {
    return null
  }
  const card = state.cards.find((candidate) => candidate.messageId === reconciled.messageId)
  return card && isPublishedSteerableCard(card) ? card.messageId : null
}
