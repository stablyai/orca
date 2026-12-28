import type { LegacyCompatibilityResult } from './orchestration-check-output'

export type OrchestrationAskResult = {
  answer: string | null
  messageId: string | null
  threadId: string
  timedOut: boolean
  timeoutMs?: number
  cancelled?: boolean
  connectionLost?: boolean
  answerMessageId?: string | null
  pending?: boolean
  /** Why no answer came: the question went unanswered, and what to do now. */
  told?: 'unanswered' | 'dropped'
  notice?: string | null
  next?: string
  legacyCompatibility?: LegacyCompatibilityResult
}
