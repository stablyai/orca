export type NativeChatFollowUpBehavior = 'queue' | 'steer' | 'interrupt'

/** Only explicit OFF disables queueing on capable hosts. */
export function nativeChatQueueFollowUps(
  settings: { readonly nativeChatQueueFollowUps?: unknown } | null | undefined
): boolean {
  return settings?.nativeChatQueueFollowUps !== false
}

/** While the agent works on a host that queues: what a plain send does, and whether its alternate would send any differently. */
export type NativeChatSendFollowUp = {
  action: NativeChatFollowUpBehavior
  offersChoice: boolean
  /** The agent can receive an explicit interrupt (`priority: 'now'`) in addition to steer and queue. */
  offersInterrupt?: boolean
}

/** Read from the send's own resolver, so a waiting command or unanswerable prompts that override the choice also withdraw it. */
export function nativeChatSendFollowUp(
  sendQueues: (alternate?: true) => boolean
): NativeChatSendFollowUp {
  const queues = sendQueues()
  return { action: queues ? 'queue' : 'steer', offersChoice: queues !== sendQueues(true) }
}

/** An answer to the agent's mid-turn question steers into that turn even when follow-ups queue. */
export function nativeChatAnswerSendIntent(
  followUp: NativeChatSendFollowUp | null | undefined
): { alternate: true } | undefined {
  return followUp?.action === 'queue' && followUp.offersChoice ? { alternate: true } : undefined
}
