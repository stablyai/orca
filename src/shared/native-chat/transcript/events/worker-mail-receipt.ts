import * as z from 'zod'
import { lazyZodSchema } from '../../../schema/lazy-zod-schema'
import { clipAtWord } from '../../../text/surrogate-safe-text-slice'
import type { AgentJournalPlainStatusItem } from '../../../agent-session/journal/agent-session-journal-types'

export const WORKER_MAIL_RECEIPT_PRESENTATION = 'worker-mail-receipt'

export const WorkerMailReceiptSchema = lazyZodSchema(() =>
  z.object({
    recipient: z.string().min(1).max(200),
    type: z.string().min(1).max(80),
    subject: z.string().max(300),
    body: z.string().max(16000),
    truncated: z.literal(true).optional(),
    relayed: z.literal(true).optional()
  })
)

export type WorkerMailReceipt = z.infer<typeof WorkerMailReceiptSchema>

export function workerMailPreview(receipt: WorkerMailReceipt): string {
  return clipAtWord(receipt.body || receipt.subject, 160)
}

export function workerMailReceiptBody(
  workerMailReceipt: WorkerMailReceipt
): AgentJournalPlainStatusItem & { workerMailReceipt: WorkerMailReceipt } {
  const { recipient, type } = workerMailReceipt
  return {
    kind: 'status',
    presentation: WORKER_MAIL_RECEIPT_PRESENTATION,
    text: [
      `${workerMailReceipt.relayed ? 'Queued' : 'Sent'} ${type} to ${recipient}`,
      workerMailPreview(workerMailReceipt)
    ]
      .filter(Boolean)
      .join(' · '),
    workerMailReceipt
  }
}
