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

export type OrchestrationSendResult = {
  next?: string
  interrupt?: SendInterruptStatus
  warnings?: SendRecipientWarning[]
  verification?:
    | { status: 'passed' | 'failed'; exitCode: number | null; outputTail: string }
    | { status: 'skipped' }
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
  /** A repeated bot request whose first message is not stored: its chat is still opening (and can fail), or it is gone. */
  | { duplicate: true }
)

/** A paired server's notice about a question that was settled meanwhile; the CLI has no text for it. */
export type OrchestrationUnsentResult = { expired: true }
