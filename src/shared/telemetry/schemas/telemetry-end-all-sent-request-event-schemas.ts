import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// Closed enums only: no ids, names, titles, paths, counts or message text.

export const TERMINAL_END_ALL_SOME_LEFT_REASONS = [
  'agent_running',
  'work_started',
  'open_elsewhere'
] as const

export const TERMINAL_END_ALL_FAILED_REASONS = [
  'host_no_answer',
  'still_running',
  'check_failed',
  'not_confirmed',
  'not_supported'
] as const

export const TERMINAL_END_ALL_NOT_STARTED_REASONS = ['list_refreshing', 'list_unreadable'] as const

export type TerminalEndAllSomeLeftReason = (typeof TERMINAL_END_ALL_SOME_LEFT_REASONS)[number]
export type TerminalEndAllFailedReason = (typeof TERMINAL_END_ALL_FAILED_REASONS)[number]

const endAllVariant = <R extends string, K extends readonly [string, ...string[]]>(
  result: R,
  reasons: K
) =>
  z
    .object({ result: z.literal(result), reason: z.enum(reasons), asked_first: z.boolean() })
    .strict()

export const terminalEndAllFinishedSchema = lazyZodSchema(() =>
  z.discriminatedUnion('result', [
    z.object({ result: z.literal('all_ended'), asked_first: z.boolean() }).strict(),
    endAllVariant('some_left', TERMINAL_END_ALL_SOME_LEFT_REASONS),
    endAllVariant('failed', TERMINAL_END_ALL_FAILED_REASONS),
    endAllVariant('not_started', TERMINAL_END_ALL_NOT_STARTED_REASONS)
  ])
)

export const CHAT_SENT_REQUEST_RECORDED_RESULTS = [
  'written',
  'chat_cleared',
  'chat_not_found',
  'chat_read_failed',
  'chat_host_not_ready',
  'recipient_unreadable',
  'write_failed'
] as const

export type ChatSentRequestRecordedResult = (typeof CHAT_SENT_REQUEST_RECORDED_RESULTS)[number]

export const chatSentRequestRecordedSchema = lazyZodSchema(() =>
  z
    .object({
      kind: z.enum(['question', 'handoff']),
      result: z.enum(CHAT_SENT_REQUEST_RECORDED_RESULTS)
    })
    .strict()
)

export const endAllSentRequestEventSchemas = {
  terminal_end_all_finished: terminalEndAllFinishedSchema,
  chat_sent_request_recorded: chatSentRequestRecordedSchema
} as const
