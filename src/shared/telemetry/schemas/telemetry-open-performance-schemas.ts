import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const OPEN_TIMING_BANDS = ['lt_100ms', 'lt_300ms', 'lt_500ms', 'lt_1s', 'lt_3s', 'lt_10s'] as const

const WORKSPACE_LONG_TASK_BANDS = ['none', '50_199ms', '200ms_plus'] as const

export function isSlowWorkspaceOpenBand(band: OpenTimingBand): boolean {
  return band === 'lt_1s' || band === 'lt_3s' || band === 'lt_10s'
}

const OPEN_WORKSPACE_COUNT_BUCKETS = ['1_5', '6_20', '21_plus'] as const

const CHAT_OPEN_FAILURE_REASONS = [
  'unreadable',
  'journal_unavailable',
  'disk_full',
  'record_missing',
  'refused',
  'read_error',
  'timed_out'
] as const

const WORKSPACE_OPEN_FAILURE_REASONS = ['missing', 'path_blocked', 'stalled'] as const

const HOST_FOLDERS_TIMING_BANDS = ['lt_1s', 'lt_3s', 'lt_10s', 'over_10s'] as const

const HOST_FOLDERS_FAILURE_REASONS = ['unreachable', 'timed_out', 'refused'] as const

/** How one computer's search inside chat messages ended; `slow` counts beside the others. */
export const CHAT_MESSAGE_SEARCH_OUTCOMES = ['completed', 'slow', 'failed'] as const

export type ChatMessageSearchOutcome = (typeof CHAT_MESSAGE_SEARCH_OUTCOMES)[number]

/** How filling a short chat page with older messages ended. */
const CHAT_FILL_OUTCOMES = ['full', 'all_shown', 'cap'] as const

export type WorkspaceLongTaskBand = (typeof WORKSPACE_LONG_TASK_BANDS)[number]
export type OpenTimingBand = (typeof OPEN_TIMING_BANDS)[number]
export type OpenWorkspaceCountBucket = (typeof OPEN_WORKSPACE_COUNT_BUCKETS)[number]
export type ChatOpenFailureReason = (typeof CHAT_OPEN_FAILURE_REASONS)[number]
export type ChatFillOutcome = (typeof CHAT_FILL_OUTCOMES)[number]
type WorkspaceOpenFailureReason = (typeof WORKSPACE_OPEN_FAILURE_REASONS)[number]
export type HostFoldersTimingBand = (typeof HOST_FOLDERS_TIMING_BANDS)[number]
export type HostFoldersFailureReason = (typeof HOST_FOLDERS_FAILURE_REASONS)[number]

export type OpenPerformanceCountKey =
  | `chat_first_${OpenTimingBand}`
  | `chat_later_${OpenTimingBand}`
  | `workspace_first_${OpenTimingBand}`
  | `workspace_repeat_${OpenTimingBand}`
  | `workspace_repeat_slow_long_task_${WorkspaceLongTaskBand}`
  | 'workspace_repeat_slow_recent_focus'
  | `chat_failed_${ChatOpenFailureReason}`
  | 'chat_failed_recovered'
  | `chat_fill_${ChatFillOutcome}`
  | 'chat_writer_replaced_readonly'
  | `workspace_failed_${WorkspaceOpenFailureReason}`
  | `host_folders_${HostFoldersTimingBand}`
  | `host_folders_failed_${HostFoldersFailureReason}`
  | 'chat_history_shown'
  | 'chat_history_name_picked'
  | 'chat_history_message_picked'
  | `chat_messages_${ChatMessageSearchOutcome}`

export const openPerformanceCountSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('chat'), band: z.enum(OPEN_TIMING_BANDS) }).strict(),
    z
      .object({ kind: z.literal('chat_failed'), reason: z.enum(CHAT_OPEN_FAILURE_REASONS) })
      .strict(),
    z.object({ kind: z.literal('chat_failed_recovered') }).strict(),
    z.object({ kind: z.literal('chat_fill'), outcome: z.enum(CHAT_FILL_OUTCOMES) }).strict(),
    z
      .object({
        kind: z.literal('workspace'),
        first: z.boolean(),
        band: z.enum(OPEN_TIMING_BANDS),
        workspaceCountBucket: z.enum(OPEN_WORKSPACE_COUNT_BUCKETS).optional(),
        longTaskBand: z.enum(WORKSPACE_LONG_TASK_BANDS).optional(),
        recentFocus: z.boolean().optional()
      })
      .strict(),
    z
      .object({
        kind: z.literal('workspace_failed'),
        reason: z.enum(WORKSPACE_OPEN_FAILURE_REASONS)
      })
      .strict(),
    z.object({ kind: z.literal('host_folders'), band: z.enum(HOST_FOLDERS_TIMING_BANDS) }).strict(),
    z
      .object({
        kind: z.literal('host_folders_failed'),
        reason: z.enum(HOST_FOLDERS_FAILURE_REASONS)
      })
      .strict(),
    z
      .object({
        kind: z.literal('chat_history'),
        shown: z.boolean(),
        picked: z.enum(['name', 'message']).optional(),
        searches: z.partialRecord(z.enum(CHAT_MESSAGE_SEARCH_OUTCOMES), z.number().int().positive())
      })
      .strict()
  ])
)

export type OpenPerformanceCountInput = z.infer<typeof openPerformanceCountSchema>

export const openPerformanceSummarySchema = lazyZodSchema(() => {
  const count = z.number().int().positive().optional()
  return z
    .object({
      usage_day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      sample_rate: z.literal(0.05),
      workspace_count_bucket: z.enum(OPEN_WORKSPACE_COUNT_BUCKETS).optional(),
      chat_first_lt_100ms: count,
      chat_first_lt_300ms: count,
      chat_first_lt_500ms: count,
      chat_first_lt_1s: count,
      chat_first_lt_3s: count,
      chat_first_lt_10s: count,
      chat_later_lt_100ms: count,
      chat_later_lt_300ms: count,
      chat_later_lt_500ms: count,
      chat_later_lt_1s: count,
      chat_later_lt_3s: count,
      chat_later_lt_10s: count,
      workspace_first_lt_100ms: count,
      workspace_first_lt_300ms: count,
      workspace_first_lt_500ms: count,
      workspace_first_lt_1s: count,
      workspace_first_lt_3s: count,
      workspace_first_lt_10s: count,
      workspace_repeat_lt_100ms: count,
      workspace_repeat_lt_300ms: count,
      workspace_repeat_lt_500ms: count,
      workspace_repeat_lt_1s: count,
      workspace_repeat_lt_3s: count,
      workspace_repeat_lt_10s: count,
      workspace_repeat_slow_long_task_none: count,
      workspace_repeat_slow_long_task_50_199ms: count,
      workspace_repeat_slow_long_task_200ms_plus: count,
      workspace_repeat_slow_recent_focus: count,
      chat_failed_unreadable: count,
      chat_failed_journal_unavailable: count,
      chat_failed_disk_full: count,
      chat_failed_record_missing: count,
      chat_failed_refused: count,
      chat_failed_read_error: count,
      chat_failed_timed_out: count,
      chat_failed_recovered: count,
      chat_fill_full: count,
      chat_fill_all_shown: count,
      chat_fill_cap: count,
      chat_writer_replaced_readonly: count,
      workspace_failed_missing: count,
      workspace_failed_path_blocked: count,
      workspace_failed_stalled: count,
      host_folders_lt_1s: count,
      host_folders_lt_3s: count,
      host_folders_lt_10s: count,
      host_folders_over_10s: count,
      host_folders_failed_unreachable: count,
      host_folders_failed_timed_out: count,
      host_folders_failed_refused: count,
      chat_history_shown: count,
      chat_history_name_picked: count,
      chat_history_message_picked: count,
      chat_messages_completed: count,
      chat_messages_slow: count,
      chat_messages_failed: count
    })
    .strict()
})
