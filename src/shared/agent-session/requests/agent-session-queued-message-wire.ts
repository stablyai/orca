// Publish queued cards, queue pause and draft mutation results together.

import type { UnreadAgentSessionFailureFact } from '../failures/agent-session-failure'
import type { AgentJournalMessageItem } from '../journal/agent-session-journal-types'
import type { StructuredAgentId } from '../lifecycle/provider-handles/agent-session-provider-handle'
import type { BotItemOwner } from '../../bots/items/bot-item-owner'

/** The draft could not be converted into a send; an explicit Send retries it. */
export const QUEUED_MESSAGE_PAUSED_SEND_FAILED = 'send_failed' as const

export type AgentSessionQueuedMessagePausedReason = typeof QUEUED_MESSAGE_PAUSED_SEND_FAILED

/** Stop/failure pause automatic sends until Resume or a new turn starts; other agents' mail still runs, except after a usage limit. A restart holds the person's earlier cards until Resume or their next send, while other agents' mail runs. Send-now delivers one card; others wait for that turn. /clear holds are unpublished. Unknown reasons render a plain pause. */
export type AgentSessionQueuePause = { reason: 'stopped' | 'failed' | 'restarted' }

/** What rides beside a frame's `queuedMessages`, published together with the list. */
export type AgentSessionQueuePublicationFields = {
  /** Null when the queue sends on its own. */
  queuePause?: AgentSessionQueuePause | null
  /** Next automatically sent card once unblocked; null while held, and when absent on older hosts. */
  nextQueuedMessageId?: string | null
}

export type AgentSessionQueuedMessagesResumeResult = {
  /** False when nothing was paused, and on a replay of an already-run Resume. */
  resumed: boolean
}

export type AgentSessionQueueBatch = {
  liveTurnId?: string
  revision: string
  messageIds: string[]
}

export type AgentSessionQueuedMessagesSendAllResult = { clientMessageId: string }

type QueueBatchTranslate = (key: string, fallback: string) => string

function queueBatchCopy(t: QueueBatchTranslate) {
  return {
    changed: t('queueBatch.changed', 'The queue changed. Check the latest messages and try again.'),
    stopping: t('queueBatch.stopping', 'Wait for the agent to stop before sending the queue.'),
    working: t('queueBatch.working', 'Wait for the agent to finish before sending the queue.'),
    unavailable: t(
      'queueBatch.unavailable',
      'Wait for the conversation to be ready before sending the queue.'
    ),
    prompt: t('queueBatch.prompt', 'Answer the pending request before sending the queue.'),
    editing: t('queueBatch.editing', 'Finish editing the queued message before sending the queue.'),
    held: t('queueBatch.held', 'A queued message is held and must be sent on its own.'),
    command: t('queueBatch.command', 'Queued slash commands must be sent on their own.'),
    separate: t('queueBatch.separate', 'A queued message must be delivered separately.'),
    settings: t('queueBatch.settings', 'Queued messages use different settings.'),
    limits: t('queueBatch.limits', 'The queued messages exceed the limits for one message.'),
    incomplete: t('queueBatch.incomplete', 'The full queue must be loaded to send all messages.')
  }
}

export const QUEUE_BATCH_BLOCK_COPY = queueBatchCopy((_key, fallback) => fallback)
export type AgentSessionQueueBatchBlock = keyof typeof QUEUE_BATCH_BLOCK_COPY
export function queueBatchBlockText(reason: string, t: QueueBatchTranslate): string | undefined {
  const match = Object.entries(QUEUE_BATCH_BLOCK_COPY).find(
    ([key, copy]) => key === reason || copy === reason
  )
  return match && t(`queueBatch.${match[0]}`, match[1])
}

/** An ID neighbor, resolved against the host's full queue at commit time. */
export type AgentSessionQueuedMessageMoveAnchor =
  | { beforeMessageId: string | null; afterMessageId?: never }
  | { afterMessageId: string; beforeMessageId?: never }

export type AgentSessionQueuedMessageMoveResult = {
  messageId: string
  status: 'moved' | 'unchanged' | 'gone' | 'stale'
}

/** Publish whole card lists on history/subscribe; image cards require the reader's agent-session.queued-image-cards.v1 capability. */
export type AgentSessionQueuedMessage = {
  messageId: string
  position: number
  body: AgentJournalMessageItem
  state: 'waiting' | 'returned'
  /** Host queue revision, present on the first published card when batch send is supported. */
  batchRevision?: string
  /** Batch blocker on the first card, excluding waiting mail the client may draw outside the queue. */
  batchBlock?: AgentSessionQueueBatchBlock
  /** This one card is held, whatever the queue's pause: its conversion failed. */
  paused?: true
  /** Whether a queue pause blocks automatic delivery of this card. Older hosts omit it. */
  queuePaused?: boolean
  /** A Stop or a restart holds it, which a rewind leaves in force; a failed turn's pause goes with the turn.
   *  Older hosts omit it. */
  heldThroughRewind?: true
  /** A usage limit, which `queuePause` leaves out, holds the queue. Older hosts omit it. */
  limitHeld?: true
  /** The host admitted this card as background work. */
  unattended?: true
  /** send_failed needs explicit Send; unknown markers remain held. queuePause is separate and published with the list. */
  pausedReason?: AgentSessionQueuedMessagePausedReason
  /** Only failed submissions return cards with reason/rejection; Stop/restart withdrawals wait again. Classify returnedRejection with returnedReason as the legacy fallback, exactly as submission rejection. */
  returnedReason?: string | null
  returnedRejection?: UnreadAgentSessionFailureFact
  /** A person's message sent to steer the running turn; the host holds it only until the turn takes it in. */
  steers?: true
  /** Owning bot preserved on an edited item-mail card; lifted beside `body` so older clients hash `body` identically. */
  itemOwner?: BotItemOwner
  /** The agent this card was sent to, when its sender picked one. The pick's options stay host-only. */
  targetAgent?: StructuredAgentId
  /** Waiting mail with no agent or model of its own. Older hosts omit this even without a pick. */
  unpickedAgentMail?: true
}

/** Removal from the published list is the outcome; no reply body/text or re-ask after a lost answer. */
export type AgentSessionQueuedMessageDeleteResult =
  | { deleted: true; messageId: string }
  /** `dispatched` means it already became a submission; `missing` covers a
   *  pruned tombstone; `changed` means another edit superseded expectedBodyFingerprint. */
  | {
      deleted: false
      messageId: string
      disposition: 'dispatched' | 'withdrawn' | 'missing' | 'changed'
    }

/** queuedMessageUpdate: unchanged also acknowledges a lost-reply Save retry; changed means a competing edit won without being overwritten. */
export type AgentSessionQueuedMessageUpdateResult =
  | { status: 'updated' | 'unchanged'; messageId: string; fingerprint: string }
  | { status: 'changed' | 'not-editable'; messageId: string }
  | { status: 'gone'; messageId: string; disposition: 'dispatched' | 'withdrawn' | 'missing' }

/** Edit lease keyed by authenticated caller/editId; renewal extends expiry, release frees only that editor's hold. */
export type AgentSessionQueuedMessageEditHoldParams = {
  sessionId: string
  messageId: string
  editId: string
} & ({ action: 'acquire'; expectedBodyFingerprint: string } | { action: 'renew' | 'release' })

export type AgentSessionQueuedMessageEditHoldResult =
  | { status: 'held'; fingerprint: string; leaseDurationMs: number; remainingMs: number }
  | { status: 'released' | 'expired' | 'changed' | 'gone' | 'not-editable' }
