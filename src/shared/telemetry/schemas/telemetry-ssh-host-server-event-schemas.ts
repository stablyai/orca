import { z } from 'zod'
import { ORCAD_BUN_DAEMON_FAILURE_REASONS } from '../../remote-runtime/orcad-distribution/orcad-bun-daemon-switch'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  SSH_RUNTIME_DURATION_BUCKETS,
  SSH_RUNTIME_HOST_NODE_MAJOR_VALUES
} from './telemetry-ssh-runtime-event-schemas'

// Measure relay retirement with closed enums; hostnames, users, paths, logs and raw errors would identify machines.

export const SSH_HOST_SERVER_OUTCOME_VALUES = ['managed', 'deployed', 'converted', 'relay'] as const

/** Why orcad can't run on a host; mirrors main's OrcadHostUnavailableReason. */
const UNAVAILABLE_REASONS = [
  // The host refuses port forwarding and can't run the stdio bridge either.
  'ssh_tunnel_unavailable',
  'unsupported_host',
  'artifacts_unavailable',
  'libc_unidentified',
  'runtime_self_test',
  'runtime_missing_library',
  'runtime_noexec',
  'windows_build_unsupported',
  'windows_no_extractor',
  'security_software',
  'native_preflight'
] as const

export const SSH_HOST_SERVER_REASON_VALUES = [
  'connected',
  'updated',
  'update_deferred',
  'update_failed',
  'update_host_newer',
  'update_rolled_back',
  'update_check_failed',
  'deployed',
  'converted',
  'source_changed',
  'relay_terminals_live',
  'relay_terminals_unverifiable',
  ...UNAVAILABLE_REASONS,
  'refused',
  'deferred',
  'failed',
  'other'
] as const

/** A conversion refusal's code without its `orcad_migration_` prefix. */
export const SSH_HOST_SERVER_REFUSAL_VALUES = [
  'none',
  'already_managed',
  'terminals',
  'target_not_found',
  'in_progress',
  'direct_ssh_connected',
  'preflight_blocked',
  'owned_by_deploy',
  'fenced_unverifiable',
  'stale_journal',
  'other'
] as const

/** A deploy's deferral code without its `orcad_` prefix, or why orcad can't run on the host. */
export const SSH_HOST_SERVER_FAILURE_VALUES = [
  ...UNAVAILABLE_REASONS,
  'activation_recovery_required',
  'candidate_preflight_failed',
  'candidate_preflight_unanswered',
  'candidate_launch_failed',
  'incumbent_identity_unverifiable',
  'outgoing_stop_incomplete',
  'activation_build_mismatch',
  'activation_daemon_absent',
  'activation_daemon_degraded',
  'activation_no_health',
  'activation_no_persistent_terminals',
  'activation_no_readiness',
  'activation_not_listening',
  'activation_pty_self_test_failed',
  'update_daemon_protocol_unverifiable',
  'update_ends_in_process_terminals',
  'update_strands_live_terminals',
  'update_terminal_census_unavailable',
  'update_terminals_running',
  'windows_launch_refused',
  'windows_command_line_unsafe',
  'ssh_session_start',
  'ssh_exec_timeout',
  'ssh_session_limit',
  'contact_lost',
  'node_download_blocked',
  'windows_launch_failed',
  'disk_full',
  'install_lock_failed',
  'readiness_failed',
  'launch_blocked',
  'tunnel_failed',
  'pairing_failed',
  'cancelled',
  'permission_denied',
  'file_missing',
  'timeout',
  'windows_script_write',
  'windows_script_exec',
  'windows_script_marker',
  'windows_node_prepare',
  'windows_script_probe',
  'remote_command_failed',
  'deploy_unclassified',
  'conversion_unclassified',
  'deferral_unclassified',
  'other'
] as const

const createHostFields = () => ({
  host_os: z.enum(['linux', 'darwin', 'win32', 'unknown']),
  host_arch: z.enum(['x64', 'arm64', 'unknown']),
  // unknown until this session probes; the decision itself never probes.
  host_libc: z.enum(['glibc', 'musl', 'none', 'unknown'])
})

/** How the client reached a managed server; `none` when the host stayed on the relay. */
export const SSH_HOST_SERVER_TRANSPORT_VALUES = [
  'tcp_forward',
  'stdio_bridge',
  'none',
  'unknown'
] as const

const WINDOWS_SHELL_EVIDENCE_VALUES = ['mingw_msys', 'powershell_fallback', 'unknown'] as const
const createWinShell = () => ({
  windows_shell_evidence: z.enum(WINDOWS_SHELL_EVIDENCE_VALUES).optional()
})

export const sshHostServerDecidedSchema = lazyZodSchema(() =>
  z
    .object({
      outcome: z.enum(SSH_HOST_SERVER_OUTCOME_VALUES),
      transport: z.enum(SSH_HOST_SERVER_TRANSPORT_VALUES),
      reason: z.enum(SSH_HOST_SERVER_REASON_VALUES),
      refusal: z.enum(SSH_HOST_SERVER_REFUSAL_VALUES),
      // True when a recorded "orcad can't run here" sent the host to the relay without a try.
      recorded: z.boolean(),
      ...createHostFields(),
      ...createWinShell(),
      duration_bucket: z.enum(SSH_RUNTIME_DURATION_BUCKETS)
    })
    .strict()
)

export const sshHostServerConversionSchema = lazyZodSchema(() =>
  z
    .object({
      phase: z.enum(['started', 'committed', 'failed']),
      failure: z.enum(['none', 'deferred', 'refused', 'error']),
      refusal: z.enum(SSH_HOST_SERVER_REFUSAL_VALUES),
      failure_code: z.enum(['none', ...SSH_HOST_SERVER_FAILURE_VALUES]),
      ...createHostFields(),
      ...createWinShell(),
      duration_bucket: z.enum(SSH_RUNTIME_DURATION_BUCKETS)
    })
    .strict()
)

export const sshHostServerDeployFailedSchema = lazyZodSchema(() =>
  z
    .object({
      // Whether the deploy ran for an empty host or inside a conversion.
      context: z.enum(['deploy', 'conversion']),
      failure: z.enum(['deferred', 'error']),
      failure_code: z.enum(SSH_HOST_SERVER_FAILURE_VALUES),
      ...createHostFields(),
      ...createWinShell(),
      duration_bucket: z.enum(SSH_RUNTIME_DURATION_BUCKETS)
    })
    .strict()
)

// COMPAT(legacy-relay-bridge): revisit 2027-01-15; drop with src/main/ssh/legacy-relay/.
export const SSH_HOST_SERVER_LEGACY_RELAY_BRIDGE_TERMINAL_VALUES = [
  'none',
  '1',
  '2_4',
  '5_9',
  '10_plus'
] as const

/** Hosts still running terminals an older Orca's relay holds, and each one's exit. */
export const sshHostServerLegacyRelayBridgeSchema = lazyZodSchema(() =>
  z
    .object({
      // `active`: at most once per target per UTC day while it bridges terminals.
      phase: z.enum(['connected', 'terminal_exited', 'active']),
      // Bridged terminals when the host connected or was active; `none` on an exit row.
      terminals: z.enum(SSH_HOST_SERVER_LEGACY_RELAY_BRIDGE_TERMINAL_VALUES),
      // Node major running or bridging the legacy relay when known; omitted when unprobed.
      host_node_major: z.enum(SSH_RUNTIME_HOST_NODE_MAJOR_VALUES).optional(),
      ...createHostFields()
    })
    .strict()
)

export const SSH_HOST_SERVER_BUN_SKIP_VALUES = [
  'low_disk',
  'disk_unknown',
  /** The host itself recorded that this Bun version failed there. */
  'failed_on_host',
  'moved_to_node',
  /** A macOS release the Bun server was not tested on. */
  'host_not_tested',
  'not_published',
  'host_record_unreadable',
  'download_failed',
  'download_no_space',
  'install_failed'
] as const

const createRuntimeHost = () => ({
  /** Absent for a Linux host over SSH. */
  host: z.enum(['wsl', 'mac']).optional(),
  /** Absent for x64. */
  arch: z.literal('arm64').optional()
})

/** Which runtime serves a Linux or Mac host while the Bun server rolls out, and what kept a host on Node. */
export const sshHostServerRuntimeSchema = lazyZodSchema(() =>
  z.discriminatedUnion('phase', [
    z
      .object({
        ...createRuntimeHost(),
        phase: z.literal('serving'),
        runtime: z.enum(['bun', 'node']),
        start_ms: z.number().int().nonnegative().optional(),
        uptime_minutes: z.number().int().nonnegative().optional(),
        /** The server process alone; `terminals` has its daemon. */
        memory_mb: z.number().int().nonnegative().optional(),
        /** Without program-file pages, which the kernel drops when it needs the room. On a Mac, its memory footprint. */
        private_memory_mb: z.number().int().nonnegative().optional()
      })
      .strict(),
    z
      .object({
        ...createRuntimeHost(),
        phase: z.literal('terminals'),
        runtime: z.enum(['bun', 'node']),
        memory_mb: z.number().int().nonnegative(),
        uptime_minutes: z.number().int().nonnegative(),
        /** Why this host's Bun server keeps its terminals on Node. */
        failure: z.enum(ORCAD_BUN_DAEMON_FAILURE_REASONS).optional()
      })
      .strict(),
    z
      .object({
        ...createRuntimeHost(),
        phase: z.enum(['downloaded', 'installed']),
        duration_ms: z.number().int().nonnegative(),
        bytes: z.number().int().nonnegative()
      })
      .strict(),
    z
      .object({
        ...createRuntimeHost(),
        phase: z.literal('skipped'),
        reason: z.enum(SSH_HOST_SERVER_BUN_SKIP_VALUES)
      })
      .strict()
  ])
)
