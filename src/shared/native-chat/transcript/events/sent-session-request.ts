import * as z from 'zod'
import {
  BOT_REQUEST_CARD_COPY,
  sentRequestHeading
} from '../../../bots/requests/bot-request-card-view'
import { lazyZodSchema } from '../../../schema/lazy-zod-schema'
import type { AgentJournalPlainStatusItem } from '../../../agent-session/journal/agent-session-journal-types'

export const SENT_SESSION_REQUEST_PRESENTATION = 'sent-session-request'

export const SentSessionRequestSchema = lazyZodSchema(() =>
  z.object({
    purpose: z.enum(['question', 'handoff']),
    recipient: z.string().min(1).max(200),
    subject: z.string().max(300)
  })
)

export type SentSessionRequest = z.infer<typeof SentSessionRequestSchema>

export function sentSessionRequestBody(
  sentSessionRequest: SentSessionRequest
): AgentJournalPlainStatusItem & { sentSessionRequest: SentSessionRequest } {
  const { purpose, recipient, subject } = sentSessionRequest
  const heading = BOT_REQUEST_CARD_COPY[sentRequestHeading(purpose)]
  return {
    kind: 'status',
    presentation: SENT_SESSION_REQUEST_PRESENTATION,
    text: [`${heading} ${recipient}`, subject].filter(Boolean).join(' · '),
    sentSessionRequest
  }
}
