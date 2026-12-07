import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { SessionId } from './structured-agent-session-identifiers'

export const AskBtwParams = lazyZodSchema(() =>
  z
    .object({
      sessionId: SessionId,
      question: z.string().trim().min(1).max(8000)
    })
    .strict()
)

export type AskBtwResult = {
  answer: string
  model?: string
  inFlightTools: number
}
