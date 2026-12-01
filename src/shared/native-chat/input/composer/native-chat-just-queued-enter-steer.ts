import {
  queuedMessageCardSteers,
  type QueuedMessageCard
} from '../../../agent-session/view/structured-agent-session-queued-cards'

type JustQueuedEnterCard = Pick<
  QueuedMessageCard,
  'messageId' | 'position' | 'text' | 'images' | 'hold' | 'command' | 'waitsForAgent'
>

type JustQueuedEnterTarget = {
  readonly messageId: string
  /** Snapshot of the published card's body once seen; null while the send is still settling. */
  readonly contentKey: string | null
  readonly position: number | null
}

export type JustQueuedEnterMachineState = {
  readonly generation: number
  readonly sessionId: string
  readonly target: JustQueuedEnterTarget | null
}

export type JustQueuedEnterComposerSnapshot = {
  readonly scopeKey: string
  readonly draft: string
  readonly imageIds: string
  readonly blocked: boolean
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

/** True when a composer snapshot transition reflects user/UI activity other than send-time clearing to empty. */
export function didComposerInvalidateJustQueuedEnter(
  previous: JustQueuedEnterComposerSnapshot,
  current: JustQueuedEnterComposerSnapshot
): boolean {
  return (
    previous.scopeKey !== current.scopeKey ||
    (current.draft !== '' && current.draft !== previous.draft) ||
    (current.imageIds !== '' && current.imageIds !== previous.imageIds) ||
    (!previous.blocked && current.blocked)
  )
}

/** Create the initial monotonic-generation state for empty-Enter queued steer tracking. */
export function createJustQueuedEnterMachineState(sessionId: string): JustQueuedEnterMachineState {
  return { generation: 0, sessionId, target: null }
}

/** Clear any armed target and advance generation so in-flight RPCs started earlier cannot arm later. */
export function invalidateJustQueuedEnterState(
  machine: JustQueuedEnterMachineState
): JustQueuedEnterMachineState {
  return {
    generation: machine.generation + 1,
    sessionId: machine.sessionId,
    target: null
  }
}

/** Arm the just-queued message ID only if no invalidating interaction/session event occurred since send start. */
export function armJustQueuedEnterState(
  machine: JustQueuedEnterMachineState,
  messageId: string,
  expectedGeneration: number,
  state: JustQueuedEnterSessionState
): JustQueuedEnterMachineState {
  if (machine.generation !== expectedGeneration || machine.sessionId !== state.sessionId) {
    return machine
  }
  if (
    messageId === '' ||
    !canSessionSteerJustQueued(state) ||
    state.isMessageActionInFlight(messageId)
  ) {
    return invalidateJustQueuedEnterState(machine)
  }
  const card = state.cards.find((candidate) => candidate.messageId === messageId)
  if (card && card.hold !== 'sending') {
    if (!isPublishedSteerableCard(card)) {
      return invalidateJustQueuedEnterState(machine)
    }
    return {
      ...machine,
      target: {
        messageId,
        contentKey: queuedCardContentKey(card),
        position: card.position
      }
    }
  }
  return {
    ...machine,
    target: { messageId, contentKey: null, position: null }
  }
}

/** Advance generation on session/queue invalidation (even when disarmed) and keep valid targets reconciled. */
export function reconcileJustQueuedEnterState(
  machine: JustQueuedEnterMachineState,
  state: JustQueuedEnterSessionState
): JustQueuedEnterMachineState {
  if (machine.sessionId !== state.sessionId || !canSessionSteerJustQueued(state)) {
    return {
      generation: machine.generation + 1,
      sessionId: state.sessionId,
      target: null
    }
  }
  const { target } = machine
  if (target === null) {
    return machine
  }
  if (state.isMessageActionInFlight(target.messageId)) {
    return invalidateJustQueuedEnterState(machine)
  }
  const card = state.cards.find((candidate) => candidate.messageId === target.messageId)
  if (!card) {
    // Bridge the 1-frame window after RPC ack ('recorded') before the journal stream publishes the card.
    return target.contentKey === null && state.pendingQueuedIds.has(target.messageId)
      ? machine
      : invalidateJustQueuedEnterState(machine)
  }
  if (card.hold === 'sending') {
    return target.contentKey === null ? machine : invalidateJustQueuedEnterState(machine)
  }
  if (!isPublishedSteerableCard(card)) {
    return invalidateJustQueuedEnterState(machine)
  }
  const contentKey = queuedCardContentKey(card)
  if (target.contentKey === null) {
    return {
      ...machine,
      target: { ...target, contentKey, position: card.position }
    }
  }
  if (target.contentKey !== contentKey || target.position !== card.position) {
    return invalidateJustQueuedEnterState(machine)
  }
  return machine
}

/** Return the target message ID only once published as a steerable card in the active session. */
export function steerableJustQueuedMessageId(
  machine: JustQueuedEnterMachineState,
  state: JustQueuedEnterSessionState
): string | null {
  const reconciled = reconcileJustQueuedEnterState(machine, state)
  if (!reconciled.target) {
    return null
  }
  const card = state.cards.find((candidate) => candidate.messageId === reconciled.target?.messageId)
  return card && isPublishedSteerableCard(card) ? card.messageId : null
}
