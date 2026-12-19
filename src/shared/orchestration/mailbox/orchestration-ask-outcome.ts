type AskReceipt = {
  messageId?: unknown
  answer?: unknown
  pending?: unknown
  timedOut?: unknown
  cancelled?: unknown
  connectionLost?: unknown
  told?: unknown
  legacyCompatibility?: unknown
}

export type OrchestrationAskOutcome = {
  outcome:
    | 'pending'
    | 'answered'
    | 'timed_out_pending'
    | 'timed_out'
    | 'connection_lost'
    | 'cancelled'
    | 'resume_required'
    | 'unanswered'
    | 'dropped'
    | 'unknown'
  pending?: boolean
}

export function orchestrationAskOutcome(receipt: AskReceipt): OrchestrationAskOutcome {
  const hasQuestionId = typeof receipt.messageId === 'string' && receipt.messageId.trim() !== ''
  const pending = typeof receipt.pending === 'boolean' ? receipt.pending : undefined
  const legacy = receipt.legacyCompatibility
  if (
    legacy &&
    typeof legacy === 'object' &&
    'resumeRequired' in legacy &&
    legacy.resumeRequired === true
  ) {
    // Replaying a committed Windows ask can also recover an already answered question.
    return { outcome: 'resume_required', pending }
  }
  if (typeof receipt.answer === 'string') {
    return { outcome: 'answered', pending: false }
  }
  if (receipt.told === 'unanswered' || receipt.told === 'dropped') {
    return { outcome: receipt.told, pending }
  }
  // A disconnected waiter can lose its transport even after someone answered the question.
  if (receipt.connectionLost === true) {
    return { outcome: 'connection_lost', pending }
  }
  if (receipt.cancelled === true) {
    return { outcome: 'cancelled', pending }
  }
  if (receipt.timedOut === true) {
    return hasQuestionId && pending !== false
      ? { outcome: 'timed_out_pending', pending: true }
      : { outcome: 'timed_out', pending }
  }
  return { outcome: pending ? 'pending' : 'unknown', pending }
}

export function resumableAskTimeoutId(receipt: AskReceipt): string | undefined {
  return typeof receipt.messageId === 'string' &&
    orchestrationAskOutcome(receipt).outcome === 'timed_out_pending'
    ? receipt.messageId
    : undefined
}

export function describeUnresumableAskTimeout(receipt: AskReceipt, waitedMs: number): string {
  const reason =
    typeof receipt.messageId === 'string' && receipt.messageId.trim()
      ? `question ${receipt.messageId} is not confirmed pending.`
      : 'question identity was not returned, so it cannot be resumed safely.'
  return `ask timeout after ${waitedMs}ms; ${reason}`
}
