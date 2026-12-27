import { z } from 'zod'
import { GUEST_HELPER_NAMES, GUEST_TASK_NAMES } from '../../runtime/guest-program'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const GUEST_HELPER_SKIP_VALUES = [
  'not_published',
  'download_failed',
  'download_no_space',
  'unsupported_host',
  'disk_unknown',
  'low_disk',
  'missing_tool',
  'not_executable',
  'checksum_mismatch',
  'self_check_failed',
  'transfer_failed',
  'disk_full',
  'connection_lost',
  'install_failed'
] as const
export type GuestHelperSkipReason = (typeof GUEST_HELPER_SKIP_VALUES)[number]

const createHost = () => z.enum(['wsl'])
const createHelper = () => z.enum(GUEST_HELPER_NAMES)
const createTask = () => z.enum(GUEST_TASK_NAMES)

/** Which runtime starts Orca's helpers on a host while the Bun program rolls out, and why one stayed or went back. */
export const guestHelperRuntimeSchema = lazyZodSchema(() =>
  z.discriminatedUnion('phase', [
    z
      .object({
        phase: z.literal('started'),
        host: createHost(),
        helper: createHelper(),
        /** `current` is the launcher that picks Orca's or the user's Node. */
        runtime: z.enum(['bun', 'current']),
        start_ms: z.number().int().nonnegative()
      })
      .strict(),
    z
      .object({
        phase: z.literal('task'),
        host: createHost(),
        helper: createTask(),
        runtime: z.enum(['bun', 'current']),
        ok: z.boolean(),
        /** The whole run, with an AI text's model time. */
        duration_ms: z.number().int().nonnegative()
      })
      .strict(),
    z
      .object({
        phase: z.literal('fell_back'),
        host: createHost(),
        helper: createHelper(),
        /** `task_failed` is a task that ran to its end without success, which can also be the user's own setup. */
        reason: z.enum(['start_failed', 'start_timeout', 'crashed', 'timed_out', 'task_failed']),
        exit_code: z.number().int().optional()
      })
      .strict(),
    z
      .object({
        phase: z.literal('downloaded'),
        duration_ms: z.number().int().nonnegative(),
        bytes: z.number().int().nonnegative()
      })
      .strict(),
    z
      .object({
        phase: z.literal('installed'),
        host: createHost(),
        duration_ms: z.number().int().nonnegative(),
        bytes: z.number().int().nonnegative()
      })
      .strict(),
    z
      .object({
        phase: z.literal('skipped'),
        host: createHost(),
        reason: z.enum(GUEST_HELPER_SKIP_VALUES)
      })
      .strict()
  ])
)
