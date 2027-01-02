import { z } from 'zod'
import { BUN_AOT_STAGED_HELPERS } from '../../runtime/bun-aot-rollout-policy'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { DAEMON_ADOPTED_APP_VERSION_MATCH } from '../daemon-adoption-telemetry'
import { linuxPackageTypeSchema } from './telemetry-app-event-schemas'

const BUN_AOT_HELPER_SWITCH_STATES = [
  'on',
  'killed',
  'all_killed',
  'breaker',
  'opted_out',
  'not_in_rollout',
  'no_binary'
] as const
export type BunAotHelperSwitchState = (typeof BUN_AOT_HELPER_SWITCH_STATES)[number]

export const BUN_AOT_HELPER_UPTIME_BUCKETS = [
  '<1m',
  '1-10m',
  '10-60m',
  '1-8h',
  '8-24h',
  '1-7d',
  '7d+'
] as const

export const BUN_AOT_HELPER_EXIT_SIGNALS = [
  'SIGABRT',
  'SIGBUS',
  'SIGFPE',
  'SIGHUP',
  'SIGILL',
  'SIGINT',
  'SIGKILL',
  'SIGSEGV',
  'SIGSYS',
  'SIGTERM',
  'SIGTRAP',
  'other'
] as const

/** Node rows of the two frequent kinds are sampled, Bun rows never are. */
export const BUN_AOT_NODE_SAMPLE_RATE = 0.1

export const bunAotRuntimeLifecycleSchema = lazyZodSchema(() =>
  z
    .object({
      action: z.enum([
        'toggle_enabled',
        'toggle_disabled',
        'download_started',
        'download_stalled',
        'download_cancelled',
        'download_failed',
        'download_succeeded',
        'removed',
        'boot_active',
        'boot_fallback',
        'auto_disabled'
      ]),
      platform: z.enum(['darwin', 'linux', 'win32']),
      arch: z.enum(['arm64', 'x64']),
      // Absent for `orca-runtime`, which runs the other helpers.
      component: z.enum(['daemon_jit']).optional(),
      enrollment: z.enum(['opt_in', 'rollout', 'bundled']).optional(),
      // Linux only: AppImages and packages switch their terminal daemon separately.
      linux_package_type: linuxPackageTypeSchema.optional(),
      duration_ms: z.number().int().nonnegative().optional(),
      bytes: z.number().int().nonnegative().optional(),
      error_code: z.string().max(120).optional(),
      // Whether the crashed or hung terminal daemon was started by the app version that reports it.
      daemon_app_version_match: z.enum(DAEMON_ADOPTED_APP_VERSION_MATCH).optional(),
      // Set when the user's Restart ended the hung daemon; absent when Orca ended it by itself.
      ended_by_restart: z.boolean().optional()
    })
    .strict()
)

export const bunAotRuntimeHealthSchema = lazyZodSchema(() =>
  z
    .object({
      runtime_mode: z.enum(['bun_aot', 'electron_node']),
      child_role: z.enum(['daemon', 'backend', 'scanner', 'sidecar']),
      enrollment: z.enum(['opt_in', 'rollout', 'bundled']).optional(),
      // Linux only: AppImages and packages switch their terminal daemon separately.
      linux_package_type: linuxPackageTypeSchema.optional(),
      ready_ms: z.number().int().nonnegative().optional(),
      failure_ms: z.number().int().nonnegative().optional(),
      // Helpers with their own switch only: `no` changes nothing, `first` is remembered, `off` ends Bun for this version.
      failure_counted: z.enum(['no', 'first', 'off']).optional(),
      // Where a macOS terminal daemon on Bun was given up on, and what had used its time.
      launch_step: z.enum(['before_bootstrap', 'bootstrap', 'waiting_for_answer']).optional(),
      launch_job: z.enum(['starting', 'running', 'stopped', 'missing', 'unreadable']).optional(),
      launch_time_left: z.enum(['none', 'lt_5s', '5s_10s', 'gte_10s']).optional(),
      previous_job_wait: z.enum(['lt_1s', '1s_3s', 'gte_3s']).optional(),
      launch_slept: z.boolean().optional(),
      // On a good start: the one before it on this version got no answer in time.
      after_slow_start: z.literal(true).optional(),
      rss_mb: z.number().int().nonnegative().optional(),
      fallback_reason: z.string().max(120).optional(),
      exit_code: z.number().int().optional(),
      // Absent on start and failed-start rows.
      phase: z.enum(['adopted', 'exited', 'found_ended', 'memory', 'busy']).optional(),
      daemon_kind: z.enum(['terminal', 'provider_relay']).optional(),
      // Which Bun build a daemon row is about; `jit` is the fast one. Absent on plain Node rows.
      daemon_build: z.enum(['jit', 'aot']).optional(),
      // Whether a Node terminal daemon uses xterm's fast path; Bun always does.
      xterm_fast_path: z.boolean().optional(),
      daemon_app_version_match: z.enum(DAEMON_ADOPTED_APP_VERSION_MATCH).optional(),
      helper_switch: z.enum(BUN_AOT_HELPER_SWITCH_STATES).optional(),
      // Absent up to 1.4.325, whose Macs read `macos-daemon-v4`.
      helper_switch_name: z.enum(BUN_AOT_STAGED_HELPERS).optional(),
      uptime_bucket: z.enum(BUN_AOT_HELPER_UPTIME_BUCKETS).optional(),
      exit_signal: z.enum(BUN_AOT_HELPER_EXIT_SIGNALS).optional(),
      // What launchd had on the ended macOS terminal daemon; `missing` is not proof of a harmless end.
      daemon_job: z.enum(['stopped', 'missing', 'unread']).optional(),
      busy_reply_ms: z.number().int().nonnegative().optional(),
      busy_reply_max_ms: z.number().int().nonnegative().optional(),
      memory_mb: z.number().int().nonnegative().optional(),
      memory_metric: z.enum(['pss', 'footprint', 'rss']).optional(),
      sample_rate: z.literal(BUN_AOT_NODE_SAMPLE_RATE).optional()
    })
    .strict()
)
