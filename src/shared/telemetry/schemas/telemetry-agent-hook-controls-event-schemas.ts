import { z } from 'zod'
import { AGENT_HOOK_WRITE_TARGETS } from '../../agent-hook-listener/configuration/agent-hook-consent'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  agentHookInstallFailedSchema,
  agentHookTransportBlockedSchema,
  agentHookUnattributedSchema
} from './telemetry-daemon-runtime-event-schemas'

export const AGENT_HOOK_SETTING_CHANGE_SOURCES = ['desktop', 'command_line', 'paired'] as const
export type AgentHookSettingChangeSource = (typeof AGENT_HOOK_SETTING_CHANGE_SOURCES)[number]

// Closed agent list shared by hook notices and settings changes; includes both managed installers and plugins.
export const agentHookControlAgentSchema = lazyZodSchema(() => z.enum(AGENT_HOOK_WRITE_TARGETS))

export const agentHookNoticeSchema = lazyZodSchema(() =>
  z
    .object({
      action: z.enum(['shown', 'settings', 'turn_off', 'got_it']),
      source: z.enum(['first_launch', 'switched_to_terminal']),
      agent: agentHookControlAgentSchema.optional()
    })
    .strict()
)

export const agentHookSettingChangedSchema = lazyZodSchema(() =>
  z.discriminatedUnion('target', [
    z
      .object({
        target: z.literal('all'),
        enabled: z.boolean(),
        source: z.enum(AGENT_HOOK_SETTING_CHANGE_SOURCES)
      })
      .strict(),
    z
      .object({
        target: z.literal('agent'),
        agent: agentHookControlAgentSchema,
        enabled: z.boolean(),
        source: z.literal('desktop')
      })
      .strict()
  ])
)

export const agentHookEventSchemas = {
  agent_hook_install_failed: agentHookInstallFailedSchema,
  agent_hook_unattributed: agentHookUnattributedSchema,
  agent_hook_transport_blocked: agentHookTransportBlockedSchema,
  agent_hook_notice: agentHookNoticeSchema,
  agent_hook_setting_changed: agentHookSettingChangedSchema
} as const
