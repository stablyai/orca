import { z } from 'zod'
import { AGENT_HOOK_TARGETS } from '../../agent-hook-listener/configuration/agent-hook-types'
import { ERRNO_CODE_PATTERN } from '../../errors/errno-code'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const AGENT_HOOK_CONSENT_MAX_DURATION_MS = 86_400_000
const ROLLOUTS = ['treatment', 'control', 'unassigned'] as const
const HOST_KINDS = ['local', 'ssh', 'wsl', 'paired', 'server'] as const
const LAUNCH_SOURCES = [
  'desktop',
  'cli',
  'orchestration',
  'mobile',
  'automatic',
  'unknown'
] as const
const VISIBLE_SURFACES = ['desktop_card', 'settings', 'cli_prompt'] as const
const SURFACES = [...VISIBLE_SURFACES, 'cli_non_interactive'] as const
const TELEMETRY_AGENTS = [
  ...AGENT_HOOK_TARGETS,
  'opencode',
  'opencode2',
  'pi',
  'omp',
  'prime-agent'
] as const
const PROMPT_ACTIONS = [
  'install',
  'install_all',
  'dont_ask_again',
  'dismiss',
  'help_opened',
  'settings_opened',
  'settings_remove'
] as const
const SKIP_REASONS = [
  'agent_disabled',
  'cli_not_found',
  'cli_presence_unknown',
  'hooks_disabled',
  'not_consented',
  'unknown'
] as const
const FAILURE_KINDS = [
  'parse',
  'write',
  'race',
  'partial',
  'not_installed',
  'permission',
  'io',
  'timeout',
  'unknown'
] as const
const ERROR_STAGES = [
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
] as const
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

export type AgentHookConsentRollout = (typeof ROLLOUTS)[number]
export type AgentHookConsentHostKind = (typeof HOST_KINDS)[number]
export type AgentHookConsentLaunchSource = (typeof LAUNCH_SOURCES)[number]
export type AgentHookConsentSurface = (typeof SURFACES)[number]
export type AgentHookConsentTelemetryAgent = (typeof TELEMETRY_AGENTS)[number]
export type AgentHookInstallFailureTelemetryKind = (typeof FAILURE_KINDS)[number]
export type AgentHookConsentErrorReason = (typeof ERROR_REASONS)[number]
export type AgentHookConsentTelemetryContext = {
  agent_hook_consent_rollout_v1: AgentHookConsentRollout
  agent_hook_consent_active: boolean
  host_kind: AgentHookConsentHostKind
}

const durationMs = () => z.number().int().min(0).max(AGENT_HOOK_CONSENT_MAX_DURATION_MS)
const contextProps = () => ({
  agent_hook_consent_rollout_v1: z.enum(ROLLOUTS),
  agent_hook_consent_active: z.boolean(),
  host_kind: z.enum(HOST_KINDS)
})

export const agentHookProfileCheckedSchema = lazyZodSchema(() => {
  const base = { ...contextProps(), duration_ms: durationMs() }
  return z.discriminatedUnion('outcome', [
    z.object({ ...base, outcome: z.literal('new'), reason: z.literal('clean') }).strict(),
    z
      .object({
        ...base,
        outcome: z.literal('existing'),
        reason: z.enum(['root_trace_present', 'footprint_present'])
      })
      .strict(),
    z
      .object({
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
      .strict()
  ])
})
export type AgentHookProfileCheckedProps = z.infer<typeof agentHookProfileCheckedSchema>

export const agentHookConsentPromptShownSchema = lazyZodSchema(() =>
  z
    .object({
      ...contextProps(),
      agent: z.enum(TELEMETRY_AGENTS),
      surface: z.enum(VISIBLE_SURFACES),
      launch_source: z.enum(LAUNCH_SOURCES)
    })
    .strict()
)

export const agentHookConsentPromptActionSchema = lazyZodSchema(() =>
  z
    .object({
      ...contextProps(),
      agent: z.enum(TELEMETRY_AGENTS),
      surface: z.enum(SURFACES),
      launch_source: z.enum(LAUNCH_SOURCES),
      action: z.enum(PROMPT_ACTIONS),
      elapsed_ms: durationMs().optional()
    })
    .strict()
    .superRefine((props, ctx) => {
      if (props.surface === 'cli_non_interactive' && props.elapsed_ms !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['elapsed_ms'],
          message: 'elapsed_ms is omitted for non-interactive CLI decisions'
        })
      }
    })
)

export const agentHookInstallResultSchema = lazyZodSchema(() => {
  const base = {
    ...contextProps(),
    agent: z.enum(TELEMETRY_AGENTS),
    launch_source: z.enum(LAUNCH_SOURCES),
    surface: z.enum(SURFACES).optional()
  }
  return z.discriminatedUnion('result', [
    z
      .object({
        ...base,
        result: z.literal('installed'),
        state: z.enum(['installed', 'partial']).optional()
      })
      .strict(),
    z.object({ ...base, result: z.literal('skipped'), skip_reason: z.enum(SKIP_REASONS) }).strict()
  ])
})

// Why (#21492): field name kept for dashboards, but it holds an errno code or 'unknown', never the raw message (home-dir paths).
export const agentHookInstallFailedSchema = lazyZodSchema(() =>
  z
    .object({
      agent: z.enum(TELEMETRY_AGENTS),
      error_message: z.union([z.literal('unknown'), z.string().regex(ERRNO_CODE_PATTERN)]),
      agent_hook_consent_rollout_v1: z.enum(ROLLOUTS).optional(),
      agent_hook_consent_active: z.boolean().optional(),
      host_kind: z.enum(HOST_KINDS).optional(),
      launch_source: z.enum(LAUNCH_SOURCES).optional(),
      surface: z.enum(SURFACES).optional(),
      failure_kind: z.enum(FAILURE_KINDS).optional()
    })
    .strict()
)

export const agentHookConsentErrorSchema = lazyZodSchema(() =>
  z
    .object({
      ...contextProps(),
      stage: z.enum(ERROR_STAGES),
      reason: z.enum(ERROR_REASONS),
      agent: z.enum(TELEMETRY_AGENTS).optional(),
      surface: z.enum(SURFACES).optional(),
      launch_source: z.enum(LAUNCH_SOURCES).optional()
    })
    .strict()
)
export type AgentHookConsentErrorProps = z.infer<typeof agentHookConsentErrorSchema>

export const agentHookConsentEventSchemas = {
  agent_hook_profile_checked: agentHookProfileCheckedSchema,
  agent_hook_consent_prompt_shown: agentHookConsentPromptShownSchema,
  agent_hook_consent_prompt_action: agentHookConsentPromptActionSchema,
  agent_hook_install_result: agentHookInstallResultSchema,
  agent_hook_consent_error: agentHookConsentErrorSchema
} as const
