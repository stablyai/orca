import { z } from 'zod'
import { AGENT_HOOK_TARGETS } from '../../agent-hook-listener/configuration/agent-hook-types'
import { ERRNO_CODE_PATTERN } from '../../errors/errno-code'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const AGENT_HOOK_CONSENT_MAX_DURATION_MS = 86_400_000
const ROLLOUTS = ['treatment', 'control', 'unassigned'] as const
const ROLLOUT_CONFIG_SOURCES = ['cached', 'fetched', 'timeout', 'failed', 'absent_flag'] as const
export type AgentHookRolloutConfigSource = (typeof ROLLOUT_CONFIG_SOURCES)[number]
const HOST_KINDS = ['local', 'ssh', 'wsl', 'paired', 'server'] as const
const SOURCES = ['desktop', 'cli', 'orchestration', 'mobile', 'automatic', 'unknown'] as const
const VISIBLE_SURFACES = ['desktop_card', 'settings', 'cli_prompt'] as const
const SURFACES = [...VISIBLE_SURFACES, 'cli_non_interactive'] as const
const AGENTS = [...AGENT_HOOK_TARGETS, 'opencode', 'opencode2', 'pi', 'omp', 'prime-agent'] as const
const ERROR_REASONS = [
  'invalid_data',
  'unavailable',
  'unsupported',
  'disconnected',
  'timeout',
  'permission',
  'io',
  'rejected',
  'unknown'
] as const

export type AgentHookConsentErrorReason = (typeof ERROR_REASONS)[number]

const durationMs = () => z.number().int().min(0).max(AGENT_HOOK_CONSENT_MAX_DURATION_MS)
const contextProps = () => ({
  agent_hook_consent_rollout_v1: z.enum(ROLLOUTS),
  agent_hook_consent_active: z.boolean(),
  host_kind: z.enum(HOST_KINDS)
})

// Why (#21492): field name kept for dashboards, but it holds an errno code or 'unknown', never the raw message (home-dir paths).
export const agentHookInstallFailedSchema = lazyZodSchema(() =>
  z.strictObject({
    agent: z.enum(AGENTS),
    error_message: z.union([z.literal('unknown'), z.string().regex(ERRNO_CODE_PATTERN)]),
    agent_hook_consent_rollout_v1: z.enum(ROLLOUTS).optional(),
    agent_hook_consent_active: z.boolean().optional(),
    host_kind: z.enum(HOST_KINDS).optional(),
    failure_kind: z
      .enum([
        'parse',
        'write',
        'race',
        'partial',
        'not_installed',
        'permission',
        'io',
        'timeout',
        'unknown'
      ])
      .optional()
  })
)

export const agentHookConsentEventSchemas = {
  agent_hook_profile_checked: lazyZodSchema(() => {
    const base = { ...contextProps(), duration_ms: durationMs() }
    return z.discriminatedUnion('outcome', [
      z.strictObject({
        ...base,
        outcome: z.literal('new'),
        reason: z.literal('clean'),
        rollout_config: z.enum(ROLLOUT_CONFIG_SOURCES).optional()
      }),
      z.strictObject({
        ...base,
        outcome: z.literal('existing'),
        reason: z.enum(['root_trace_present', 'footprint_present'])
      }),
      z.strictObject({
        ...base,
        outcome: z.literal('unknown'),
        reason: z.enum([
          'root_trace_unknown',
          'home_unknown',
          'footprint_unknown',
          'timeout',
          'error',
          'store_write_failed'
        ])
      })
    ])
  }),
  agent_hook_consent_prompt_shown: lazyZodSchema(() =>
    z.strictObject({
      ...contextProps(),
      agent: z.enum(AGENTS),
      surface: z.enum(VISIBLE_SURFACES),
      launch_source: z.enum(SOURCES)
    })
  ),
  agent_hook_consent_prompt_action: lazyZodSchema(() => {
    const base = {
      ...contextProps(),
      agent: z.enum(AGENTS),
      launch_source: z.enum(SOURCES),
      action: z.enum([
        'install',
        'install_all',
        'dont_ask_again',
        'dismiss',
        'help_opened',
        'settings_opened',
        'settings_remove'
      ])
    }
    return z.union([
      z.strictObject({ ...base, surface: z.enum(VISIBLE_SURFACES), elapsed_ms: durationMs() }),
      z.strictObject({ ...base, surface: z.literal('cli_non_interactive') })
    ])
  }),
  agent_hook_install_result: lazyZodSchema(() => {
    const base = {
      ...contextProps(),
      agent: z.enum(AGENTS),
      launch_source: z.enum(SOURCES),
      surface: z.enum(SURFACES).optional()
    }
    return z.discriminatedUnion('result', [
      z.strictObject({
        ...base,
        result: z.literal('installed'),
        state: z.enum(['installed', 'partial']).optional()
      }),
      z.strictObject({
        ...base,
        result: z.literal('skipped'),
        skip_reason: z.enum([
          'agent_disabled',
          'cli_not_found',
          'cli_presence_unknown',
          'hooks_disabled',
          'not_consented',
          'unknown'
        ])
      })
    ])
  }),
  agent_hook_consent_error: lazyZodSchema(() =>
    z.strictObject({
      ...contextProps(),
      stage: z.enum([
        'admission_read',
        'admission_write',
        'consent_read',
        'consent_write',
        'presence',
        'script_refresh',
        'prompt',
        'ipc',
        'rpc',
        'relay'
      ]),
      reason: z.enum(ERROR_REASONS),
      agent: z.enum(AGENTS).optional(),
      surface: z.enum(SURFACES).optional(),
      launch_source: z.enum(SOURCES).optional()
    })
  )
} as const

type ProfileCheckedProps = z.infer<typeof agentHookConsentEventSchemas.agent_hook_profile_checked>
export type AgentHookProfileCheckedDetail = ProfileCheckedProps extends infer T
  ? T extends { outcome: unknown; reason: unknown }
    ? Omit<
        T,
        'agent_hook_consent_rollout_v1' | 'agent_hook_consent_active' | 'host_kind' | 'duration_ms'
      >
    : never
  : never
