import type { SendInterruptStatus } from '../../rpc-contract/orchestration/orchestration-params'
import type { WorkerFollowUpReceipt } from '../workers/orchestration-worker-start-result'

type LifecycleSendResult =
  | {
      action: 'completed' | 'failed'
      authority?: 'run_home' | 'worker_server_legacy'
      autoReleaseAt?: string
    }
  | { action: 'settled'; outcome: 'succeeded' | 'failed'; duplicate?: boolean }
  | { action: 'rejected'; code: string; reason: string }
  /** The report settled nothing. */
  | { action: 'ignored' | 'heartbeat_recorded' }

type SendRecipientWarning = {
  code: string
  recipient: string
  message: string
}

type SendForQuestionReceipt = { question: string; linked: boolean; why?: string }

export type OrchestrationHandoverTransferredItem = {
  number: number
  uid: string
  title: string
  previousChatId: string
  eventId: string | null
  unchanged?: true
}

export type OrchestrationHandoverItemTransferFailure = {
  number: number
  uid: string
  code: string
  reason: string
}

export type OrchestrationHandoverItemTransferUncertain = {
  number: number
  uid: string
  code: string
  reason: string
}

export type OrchestrationHandoverReceipt = {
  /** True only when the target chat confirmed accepting the handover turn (false when queued or pending). */
  delivered: boolean
  botId: string
  botName: string
  fromChatId: string
  targetChatId: string
  targetSessionId: string
  targetChatTitle?: string | null
  clientMessageId: string
  /** True when the turn was queued behind an active turn in the target chat and is not yet accepted. */
  queued?: true
  /** True when the turn was submitted to the target chat but acceptance is still pending/unconfirmed. */
  pending?: true
  createdChat?: true
  transferredItem?: OrchestrationHandoverTransferredItem
  /** Present when the turn was delivered, queued, or submitted, but the requested --item was not moved. */
  itemNotTransferred?: OrchestrationHandoverItemTransferFailure
  /** Present when the turn was delivered or resumed with unknown acceptance, and Orca could not confirm whether --item moved. */
  itemTransferUncertain?: OrchestrationHandoverItemTransferUncertain
}

export type OrchestrationSendResult = {
  next?: string
  interrupt?: SendInterruptStatus
  warnings?: SendRecipientWarning[]
} & (
  | {
      message: { id: string; run_id?: string }
      lifecycle?: LifecycleSendResult
      forQuestion?: SendForQuestionReceipt
      legacyCompatibility?: { replayed: boolean }
    }
  | { messages: { id: string }[]; recipients: number }
  | WorkerFollowUpReceipt
  | {
      relay: {
        messageId: string
        sequence: number
        dispatchId: string
        destination?: 'run_home' | 'worker'
        accepted: true
      }
      lifecycle?: LifecycleSendResult
      forQuestion?: SendForQuestionReceipt
    }
  | { recorded: { item: number; bot: string } }
  | {
      recorded: {
        taskId: string
        dispatchId: string
        progressNote: string
        progressUpdatedAt?: string
      }
    }
  | { handover: OrchestrationHandoverReceipt }
  /** A repeated bot request whose first message is not stored: its chat is still opening (and can fail), or it is gone. */
  | { duplicate: true }
)

/** A paired server's notice about a question that was settled meanwhile; the CLI has no text for it. */
export type OrchestrationUnsentResult = { expired: true }
