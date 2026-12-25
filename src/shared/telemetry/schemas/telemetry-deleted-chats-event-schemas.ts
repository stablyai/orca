import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// Why: whether deleting chats with their workspace frees space without failures, and how much.
// Buckets and fixed enums only: never a path, chat, workspace or host id, or chat content.

export const DELETED_CHATS_COUNT_BUCKETS = [
  '0',
  '1_10',
  '11_100',
  '101_1000',
  '1001_10000',
  'gt_10000'
] as const

export const DELETED_CHATS_BYTES_BUCKETS = [
  'lt_10mb',
  '10mb_100mb',
  '100mb_1gb',
  '1gb_10gb',
  'gte_10gb'
] as const

export const CHAT_HISTORY_CLEANUP_BYTES_BUCKETS = [
  '0',
  'lt_10mb',
  '10mb_100mb',
  '100mb_1gb',
  '1gb_10gb',
  'gte_10gb'
] as const

export const DELETED_CHATS_DURATION_BUCKETS = [
  'lt_1s',
  '1s_10s',
  '10s_1m',
  '1m_10m',
  '10m_1h',
  'gte_1h'
] as const

export const CHAT_HISTORY_CLEANUP_OUTCOMES = [
  'completed',
  'budget_resumed',
  'skipped_catalog_incomplete',
  'skipped_no_nested_parents',
  'timed_out',
  'failed'
] as const

export const CHAT_HISTORY_CLEANUP_KEPT_REASONS = [
  'none',
  'unsupported_agent',
  'no_writer_locks',
  'open_in_codex',
  'idle_grace',
  'uncopied',
  'active_or_open',
  'resumed_elsewhere',
  'fork_referenced',
  'attached_child',
  'spawned_child',
  'fork_index_incomplete',
  'empty_plain_with_compressed_sibling',
  'archive_restored_during_scan',
  'protected_root',
  'changed_mid_check',
  'unreadable',
  'invalid_stem',
  'codex_reconciliation_skipped',
  'still_allowed_false',
  'listed_claim',
  'not_in_parent',
  'still_exists'
] as const

const count = lazyZodSchema(() => z.enum(DELETED_CHATS_COUNT_BUCKETS))
const cleanupBytes = lazyZodSchema(() => z.enum(CHAT_HISTORY_CLEANUP_BYTES_BUCKETS))
const duration = lazyZodSchema(() => z.enum(DELETED_CHATS_DURATION_BUCKETS))

/** One cleanup run's sweep of chats whose workspace folder is gone (including skips, timeouts and failures). */
export const chatHistoryCleanupRunSchema = lazyZodSchema(() =>
  z
    .object({
      trigger: z.enum(['startup', 'hourly', 'settings', 'run-now', 'cli', 'work-settled', 'retry']),
      outcome: z.enum(CHAT_HISTORY_CLEANUP_OUTCOMES),
      orca_chats_on: z.boolean(),
      transcripts_on: z.boolean(),
      nested_parents_bucket: count,
      orca_chats_deleted_bucket: count,
      orca_chats_bytes_bucket: cleanupBytes,
      orca_chats_kept_bucket: count,
      orca_chats_failed_bucket: count,
      claude_deleted_bucket: count,
      claude_bytes_bucket: cleanupBytes,
      claude_kept_bucket: count,
      claude_failed_bucket: count,
      codex_deleted_bucket: count,
      codex_bytes_bucket: cleanupBytes,
      codex_kept_bucket: count,
      codex_failed_bucket: count,
      other_agents_deleted_bucket: count,
      other_agents_bytes_bucket: cleanupBytes,
      other_agents_kept_bucket: count,
      other_agents_failed_bucket: count,
      out_of_scope_bucket: count,
      top_kept_reason: z.enum(CHAT_HISTORY_CLEANUP_KEPT_REASONS),
      elapsed_ms_bucket: duration
    })
    .strict()
)

export const DELETED_CHATS_DISCARD_STAGES = ['find', 'delete'] as const

export const DELETED_CHATS_DISCARD_FAILURE_REASONS = [
  'reader_start_timeout',
  'reader_stopped',
  'writer_stopped',
  'disk_full',
  'disk_error',
  'database_busy',
  'database_damaged',
  'unexpected'
] as const

export type DeletedChatsDiscardStage = (typeof DELETED_CHATS_DISCARD_STAGES)[number]
export type DeletedChatsDiscardFailureReason =
  (typeof DELETED_CHATS_DISCARD_FAILURE_REASONS)[number]

/** One background pass deleting the saved rows of deleted chats; bytes are the rows' own text. */
export const deletedChatsDiscardSchema = lazyZodSchema(() =>
  z
    .object({
      chats_bucket: count,
      bytes_bucket: z.enum(DELETED_CHATS_BYTES_BUCKETS),
      failed: z.boolean(),
      stage: z.enum(DELETED_CHATS_DISCARD_STAGES).optional(),
      failure_reason: z.enum(DELETED_CHATS_DISCARD_FAILURE_REASONS).optional(),
      sample_rate: z.literal(0.05).optional(),
      elapsed_ms_bucket: duration
    })
    .strict()
)
