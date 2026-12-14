import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { NESTED_REPO_COUNT_BUCKETS } from '../nested-repo-telemetry'
import {
  PREPARED_CHECKOUT_MISS_REASONS,
  PREPARED_CHECKOUT_ORIGINS,
  PREPARED_CHECKOUT_RESETS,
  WORKSPACE_CREATE_ENTRY_POINTS,
  WORKTREE_CREATE_EXECUTION_HOSTS,
  WORKTREE_CREATE_PHASES,
  type WorktreeCreatePhase
} from '../../worktree/creation/create-timing-vocabulary'

// Numbers and closed enums exclude repo-identifying paths/branches/refs/errors. Fields are optional for folder workspaces and untimed creates.

const durationMsSchema = lazyZodSchema(() => z.number().int().nonnegative().optional())

export const WORKTREE_COUNT_BUCKETS = [
  '1',
  '2-5',
  '6-20',
  '21-100',
  '101-300',
  '301-1000',
  '1001+'
] as const

/** Tracked index-entry buckets separate repo sizes that drive checkout cost. */
export const REPO_FILE_COUNT_BUCKETS = ['<1k', '1k-10k', '10k-100k', '100k-500k', '500k+'] as const

export const POST_CHECKOUT_HOOK_PRESENCE_VALUES = [
  'present',
  'absent',
  'custom_hooks_path',
  'unknown'
] as const

const phaseDurationProperties = {
  resolve_name_ms: durationMsSchema,
  refresh_base_ref_ms: durationMsSchema,
  git_worktree_add_ms: durationMsSchema,
  prepared_checkout_claim_ms: durationMsSchema,
  prepared_checkout_wait_ms: durationMsSchema,
  prepared_checkout_finalize_ms: durationMsSchema,
  prepared_checkout_discard_ms: durationMsSchema,
  list_created_worktree_ms: durationMsSchema,
  persist_metadata_ms: durationMsSchema,
  create_symlinks_ms: durationMsSchema,
  resolve_shared_directories_ms: durationMsSchema,
  resolve_worktreeinclude_ms: durationMsSchema,
  create_shared_directories_ms: durationMsSchema,
  copy_worktreeinclude_ms: durationMsSchema,
  prepare_setup_ms: durationMsSchema,
  spawn_startup_terminal_ms: durationMsSchema
}

type _PhaseKeys = `${WorktreeCreatePhase}_ms`
type _PhaseDurationKeys = keyof typeof phaseDurationProperties
type _PhaseDurationSync = [_PhaseKeys] extends [_PhaseDurationKeys]
  ? [_PhaseDurationKeys] extends [_PhaseKeys]
    ? true
    : never
  : never
const _phaseDurationSyncCheck: _PhaseDurationSync = true
void _phaseDurationSyncCheck

const countSchema = lazyZodSchema(() => z.number().int().nonnegative().optional())

const workspaceCreateContextProperties = {
  create_entry_point: lazyZodSchema(() => z.enum(WORKSPACE_CREATE_ENTRY_POINTS).optional()),
  execution_host: lazyZodSchema(() => z.enum(WORKTREE_CREATE_EXECUTION_HOSTS).optional()),
  /** Most other worktree creates running in this app at once during this one. */
  concurrent_creates: countSchema,
  /** Most prepared-checkout builds and discards running at once during this create, not counting
   *  the prepared checkout this create used. */
  concurrent_preparations: countSchema
}

const preparedCheckoutProperties = {
  prepared_checkout: lazyZodSchema(() => z.enum(['hit', 'miss']).optional()),
  /** Hit only: the reset the prepared checkout needed before it was handed over. */
  prepared_checkout_reset: lazyZodSchema(() => z.enum(PREPARED_CHECKOUT_RESETS).optional()),
  /** Hit only: the new-worktree UI's prefetch, the automatic burst replacement, or that
   *  replacement which the prefetch then asked for too. */
  prepared_checkout_origin: lazyZodSchema(() => z.enum(PREPARED_CHECKOUT_ORIGINS).optional()),
  /** Hit only: from the start of the prepared checkout's build to it being ready. */
  prepared_checkout_build_ms: durationMsSchema,
  /** Hit only: how long it sat ready before this create claimed it; 0 when the create waited. */
  prepared_checkout_idle_ms: durationMsSchema,
  prepared_checkout_miss_reason: lazyZodSchema(() =>
    z.enum(PREPARED_CHECKOUT_MISS_REASONS).optional()
  )
}

// `repeat_created`: a second workspace created from one card, which only "Create more" keeps open.
export const workspaceCreateMoreSchema = lazyZodSchema(() =>
  z.object({ action: z.enum(['shown', 'enabled', 'repeat_created']) }).strict()
)

export const TASK_FOLDER_ROOT_KINDS = ['git', 'folder'] as const

export const workspaceCreatedTimingProperties = {
  total_ms: durationMsSchema,
  /** Wall-clock time no timed phase covers. */
  unattributed_ms: durationMsSchema,
  // The prepared_checkout_* phases run inside git_worktree_add, so the plain checkout is the
  // add minus them.
  ...phaseDurationProperties,
  ...preparedCheckoutProperties,
  ...workspaceCreateContextProperties,
  worktree_count_bucket: lazyZodSchema(() => z.enum(WORKTREE_COUNT_BUCKETS).optional()),
  repo_file_count_bucket: lazyZodSchema(() => z.enum(REPO_FILE_COUNT_BUCKETS).optional()),
  post_checkout_hook: lazyZodSchema(() => z.enum(POST_CHECKOUT_HOOK_PRESENCE_VALUES).optional()),
  task_folder_root: lazyZodSchema(() => z.enum(TASK_FOLDER_ROOT_KINDS).optional()),
  task_folder_member_count_bucket: lazyZodSchema(() => z.enum(NESTED_REPO_COUNT_BUCKETS).optional())
}

/** `untimed` = the create failed outside every timed phase. */
export const WORKSPACE_CREATE_FAILED_PHASE_VALUES = [...WORKTREE_CREATE_PHASES, 'untimed'] as const

export const workspaceCreateFailedProperties = {
  failed_phase: lazyZodSchema(() => z.enum(WORKSPACE_CREATE_FAILED_PHASE_VALUES).optional()),
  /** Elapsed time from the start of the create to the failure. */
  total_ms: durationMsSchema,
  ...preparedCheckoutProperties,
  prepared_checkout_wait_ms: durationMsSchema,
  ...workspaceCreateContextProperties
}
