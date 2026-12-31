import { z } from 'zod'
import { AGENT_HOOK_TARGETS } from '../../agent-hook-listener/configuration/agent-hook-types'
import { AGENT_HOOK_SOURCES } from '../../agent-hook-listener/transport/agent-hook-relay'
import { ERRNO_CODE_PATTERN } from '../../errors/errno-code'
import { DAEMON_START_FAILURE_CAUSES, DAEMON_START_STAGES } from './daemon-start-failure'
import { errorClassSchema, settingsChangedKeySchema } from './telemetry-property-schemas'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { RUST_NATIVE_DAEMON_LAUNCH_DETAILS } from './rust-native-daemon-launch-details'
export type { RustNativeDaemonLaunchDetail } from './rust-native-daemon-launch-details'

// Enum-only start-failure signals diagnose fleet outages without sending raw stderr (v1.4.129-rc.1).
export const daemonStartFailedSchema = lazyZodSchema(() =>
  z
    .object({
      error_class: errorClassSchema,
      cause: z.enum(DAEMON_START_FAILURE_CAUSES).optional(),
      // What the start was doing when it failed.
      stage: z.enum(DAEMON_START_STAGES).optional(),
      // False for the start that runs with the app; true when a first terminal or Restart asked for it.
      on_demand: z.boolean().optional(),
      duration_ms: z.number().int().nonnegative().optional()
    })
    .strict()
)

const runtimeRpcStartErrorClassSchema = lazyZodSchema(() =>
  z.enum(['permission_denied', 'address_in_use', 'storage_unavailable', 'invalid_path', 'unknown'])
)
export type RuntimeRpcStartErrorClass = z.infer<typeof runtimeRpcStartErrorClassSchema>

// Discovery errors may contain user paths; send only closed filesystem/socket categories.
export const runtimeRpcStartFailedSchema = lazyZodSchema(() =>
  z.object({ error_class: runtimeRpcStartErrorClassSchema }).strict()
)

// Why: classify session-killing 1013 closures as producer size failures or queue backpressure.
export const remoteOutboundBudgetCloseSchema = lazyZodSchema(() =>
  z
    .object({
      emitter: z.enum(['size', 'queue']),
      // Which limit fired, and the RPC method that queued the most since the socket's backlog began.
      cap: z
        .enum([
          'maxQueuedBytes',
          'maxQueuedFrames',
          'maxFrameBytes',
          'claimQueuedBytes',
          'sendFailed',
          'bufferedBytes',
          'socketSources'
        ])
        .optional(),
      top_method: z
        .string()
        .max(80)
        .regex(/^[A-Za-z][\w.]*$/)
        .optional()
    })
    .strict()
)

// Main deadlocks yield no crash report. self_recovered separates stalls that resolved from those a recovery kill might help;
// keep observed unresponsive_ms raw to calibrate the 45s threshold without assuming every stall needs termination.
export const mainThreadHangDetectedSchema = lazyZodSchema(() =>
  z
    .object({
      unresponsive_ms: z.number().int().nonnegative(),
      self_recovered: z.boolean(),
      native_top_frames: z.array(z.string().max(180)).max(24).optional(),
      macos_build: z
        .string()
        .max(64)
        .regex(/^macOS \d+(?:\.\d+){0,3} \([A-Za-z0-9]+\)$/)
        .optional(),
      menu_bar_icon: z.boolean().nullable().optional(),
      // Which process owned the macOS menu-bar item; splits the AppKit scene deadlock group by host.
      menu_bar_host: z
        .enum(['helper', 'in-process', 'in-process-fallback', 'helper-gave-up'])
        .optional(),
      // The launch that reports a hang may run another version than the one that hung.
      detected_app_version: z.string().max(64).optional()
    })
    .strict()
)

// Measure Codex app-server trust grants instead of computed trusted_hash: fallback/verify_failed detect rollout failures.
// Omit steady ledger skips (launch volume only); lane separates real/managed homes and closed error/verify classes explain failures without raw errors.
export const codexTrustGrantSchema = lazyZodSchema(() =>
  z
    .object({
      outcome: z.enum(['granted', 'fallback', 'verify_failed']),
      host_kind: z.enum(['native', 'wsl']),
      lane: z.enum(['real-home', 'managed']),
      fallback_reason: z
        .enum([
          'disabled',
          'no-managed-entries',
          'unsupported',
          'unsupported-cached',
          'verify-failed',
          'retry-cached',
          'error'
        ])
        .optional(),
      error_class: z
        .enum([
          'binary-missing',
          'timeout',
          'entry-failed',
          'early-exit',
          'rpc-failed',
          'unexpected'
        ])
        .optional(),
      verify_class: z
        .enum([
          'list-mismatch',
          'post-grant-untrusted',
          'post-grant-mismatch',
          'unexpected-key',
          'duplicate-key',
          'coverage'
        ])
        .optional()
    })
    .strict()
)

export const settingsChangedSchema = lazyZodSchema(() =>
  z
    .object({
      setting_key: settingsChangedKeySchema,
      value_kind: z.enum(['bool', 'enum'])
    })
    .strict()
)

export const codexServerLaunchedSchema = lazyZodSchema(() =>
  z
    .object({
      mode: z.enum(['shared', 'dedicated', 'fallback']),
      reason: z
        .enum(['custom_command', 'tool_front', 'app_bound', 'own_run_kept', 'uncontained'])
        .optional()
    })
    .strict()
)

export const codexServerStartedSchema = lazyZodSchema(() =>
  z
    .object({
      mode: z.enum(['shared', 'dedicated', 'fallback']),
      relayed: z.boolean()
    })
    .strict()
)

export const CODEX_PROBLEM_VERSION_PATTERN = /^\d{1,4}\.\d{1,4}\.\d{1,6}(?![\s\S])/

export const codexSharedServerProblemSchema = lazyZodSchema(() =>
  z
    .object({
      reason: z.enum([
        'join_failed',
        'crashed',
        'protocol_failure',
        'hang_retired',
        'stop_unproven',
        'system_home_refused'
      ]),
      stage: z
        .enum([
          'spawn',
          'initialize',
          'exited_before_join',
          'announce',
          'fresh_start',
          'other_join',
          'open_unanswered',
          'turn_start_unanswered',
          'request_silent',
          'running',
          'stop'
        ])
        .optional(),
      error_class: z
        .enum([
          'timeout',
          'executable_missing',
          'spawn_other',
          'exit_code',
          'signal',
          'protocol',
          'stdin_closed',
          'owner_lost',
          'relay_lost',
          'relay_stopped',
          'journal',
          'other'
        ])
        .optional(),
      relay_stop_reason: z
        .enum([
          'line_too_large',
          'line_unreadable',
          'line_undeliverable',
          'spool_unreadable',
          'idle_stopped',
          'cap_stopped',
          'closed'
        ])
        .optional(),
      exit_code: z.enum(['0', '1', '2', '101', '128_plus', 'other']).optional(),
      exit_signal: z
        .enum(['SIGKILL', 'SIGTERM', 'SIGSEGV', 'SIGABRT', 'SIGBUS', 'other', 'none'])
        .optional(),
      codex_version: z
        .union([z.string().regex(CODEX_PROBLEM_VERSION_PATTERN), z.literal('unknown')])
        .optional(),
      auth_mode: z.enum(['chatgpt', 'api_key', 'other', 'unknown']).optional(),
      relayed: z.boolean().optional(),
      mode: z.enum(['shared', 'dedicated', 'fallback']).optional(),
      reattached: z.boolean().optional(),
      exit_cause: z
        .enum([
          'host_quitting',
          'watcher_lost',
          'input_failed',
          'input_open',
          'input_closed',
          'unknown'
        ])
        .optional(),
      server_age: z.enum(['lt_15s', 'lt_1m', 'lt_10m', 'lt_1h', 'ge_1h']).optional(),
      chats_on_server: z.enum(['1', '2', '3_5', '6_plus']).optional(),
      reader_paused: z.boolean().optional(),
      fallback: z.enum(['none', 'succeeded', 'failed']).optional()
    })
    .strict()
)

// Verify profile authority/migration rollout with enums only; never send paths, profile IDs or serialized state.
export const profileStateAuthoritySelectedSchema = lazyZodSchema(() =>
  z
    .object({
      backend: z.enum(['json', 'sqlite']),
      classification: z.enum(['neither', 'json-only', 'sqlite-only', 'both']),
      authority_mode: z.enum(['legacy', 'sqlite-candidate', 'sqlite-established']),
      runtime: z.enum(['desktop', 'orcad']),
      migrated: z.boolean()
    })
    .strict()
)

// Managed-hook installer label from `AGENT_HOOK_TARGETS`, distinct from `AGENT_KIND_VALUES`; `claude` (not `claude-code`) is intentional.
const hookInstallAgentSchema = lazyZodSchema(() => z.enum(AGENT_HOOK_TARGETS))
export type HookInstallAgent = z.infer<typeof hookInstallAgentSchema>

// Why (#21492): field name kept for dashboards, but it holds an errno code or 'unknown', never the raw message (home-dir paths).
export const agentHookInstallFailedSchema = lazyZodSchema(() =>
  z
    .object({
      agent: hookInstallAgentSchema,
      error_message: z.union([z.literal('unknown'), z.string().regex(ERRNO_CODE_PATTERN)]),
      step: z.enum(['folder', 'temp', 'backup', 'replace', 'unknown']).optional()
    })
    .strict()
)

// Measure paneKey routing failures.
export const agentHookUnattributedSchema = lazyZodSchema(() =>
  z.object({ reason: z.enum(['empty_pane_key', 'unknown_tab_id']) }).strict()
)

// Security software resetting loopback hook bodies can kill all runtime status (#11217). Count only;
// truncated bodies contain prompts/tool I/O, so send nothing derived from them.
export const agentHookTransportBlockedSchema = lazyZodSchema(() =>
  z.object({ count: z.number().int().nonnegative() }).strict()
)

const AGENT_HOOK_LATE_STAGES = ['start', 'files', 'input', 'listener'] as const
export type AgentHookLateStage = (typeof AGENT_HOOK_LATE_STAGES)[number]
const AGENT_HOOK_LATE_STAGE_SET: ReadonlySet<string> = new Set(AGENT_HOOK_LATE_STAGES)

export function isAgentHookLateStage(value: unknown): value is AgentHookLateStage {
  return typeof value === 'string' && AGENT_HOOK_LATE_STAGE_SET.has(value)
}

// Closed enums only; the helper sends no pane identifiers, paths or payloads.
const agentHookRanLongSchema = lazyZodSchema(() =>
  z
    .object({
      agent: z.enum(AGENT_HOOK_SOURCES),
      stage: z.enum(AGENT_HOOK_LATE_STAGES)
    })
    .strict()
)

export const agentHookEventSchemas = {
  agent_hook_install_failed: agentHookInstallFailedSchema,
  agent_hook_unattributed: agentHookUnattributedSchema,
  agent_hook_transport_blocked: agentHookTransportBlockedSchema,
  agent_hook_ran_long: agentHookRanLongSchema,
  windows_claude_hook_helper_checked: lazyZodSchema(() =>
    z
      .object({
        program: z.enum(['claude', 'post']),
        reason: z.enum([
          'missing',
          'denied',
          'failed_to_start',
          'timeout',
          'bad_result',
          'copy_failed',
          'rename_failed'
        ])
      })
      .strict()
  )
} as const
export type WindowsClaudeHookHelperCheckReason = z.infer<
  typeof agentHookEventSchemas.windows_claude_hook_helper_checked
>['reason']
export type WindowsHookHelperCheckProgram = z.infer<
  typeof agentHookEventSchemas.windows_claude_hook_helper_checked
>['program']

// Tracks Rust native daemon launches and Node fallback reasons so Node fallbacks can be retired safely.
export const rustNativeDaemonLaunchSchema = lazyZodSchema(() =>
  z
    .object({
      daemon: z.enum(['terminal_host', 'file_watcher']),
      outcome: z.enum(['launched', 'handover_succeeded', 'fallback_node']),
      reason: z.enum([
        'ok',
        'disabled_env',
        'binary_missing',
        'windows_relocation_failed',
        'relocation_failed',
        'spawn_error',
        'startup_timeout',
        'handover_failed',
        'disabled_after_failure'
      ]),
      detail: z.enum(RUST_NATIVE_DAEMON_LAUNCH_DETAILS).optional()
    })
    .strict()
)

const APPIMAGE_COPY_PROBLEMS = ['too_slow', 'disk_space', 'cannot_run_programs', 'other'] as const
export type AppImageCopyProblem = (typeof APPIMAGE_COPY_PROBLEMS)[number]

// Records once per session why the terminal service started without the unpacked AppImage copy.
export const appImageCopyMissingSchema = lazyZodSchema(() =>
  z.object({ problem: z.enum(APPIMAGE_COPY_PROBLEMS) }).strict()
)

export const SLOW_PROCESS_START_DURATION_BUCKETS = [
  '4s_10s',
  '10s_30s',
  '30s_60s',
  'gte_60s'
] as const

// Records process creations that took 4 s or more, once per session per program kind.
export const slowProcessStartSchema = lazyZodSchema(() =>
  z
    .object({
      program: z.enum(['chat_reader', 'heavy_worker', 'runtime_other', 'agent']),
      thread: z.enum(['worker', 'main']),
      outcome: z.enum(['used', 'moved_in_process', 'replaced', 'failed']),
      duration: z.enum(SLOW_PROCESS_START_DURATION_BUCKETS)
    })
    .strict()
)

// Live terminals whose workspace or project is gone: whether Orca ended them, once per pass that found any.
export const unseenTerminalCleanupSchema = lazyZodSchema(() =>
  z
    .object({
      missing: z.enum(['workspace', 'project']),
      outcome: z.enum(['ended', 'not_proven', 'stop_failed'])
    })
    .strict()
)
