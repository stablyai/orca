import { z } from 'zod'
import { AI_VAULT_AGENTS } from '../../ai-vault/contracts/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { pluginAgentSessionIdSchema } from '../workers/plugin-host-api-panel-methods'
import { pluginWorkspaceIdSchema } from '../workers/plugin-host-api-workspace-methods'

// workspace.list can fall back to a path-bearing worktree id. Never send that fallback.
export const pluginHistoryWorkspaceIdSchema = lazyZodSchema(() =>
  pluginWorkspaceIdSchema.regex(/^(?:folder:|identity:wt2:local:)[\w.~-]+$/)
)

const opaqueSessionId = lazyZodSchema(() =>
  pluginAgentSessionIdSchema.refine((id) => !/[\\/%]/.test(id))
)

export const pluginHistorySelectionSchema = lazyZodSchema(() =>
  z.strictObject({
    hostId: z.literal(LOCAL_EXECUTION_HOST_ID),
    agent: z.enum(AI_VAULT_AGENTS),
    sessionId: opaqueSessionId,
    chatId: opaqueSessionId.optional(),
    workspaceId: pluginHistoryWorkspaceIdSchema.nullable()
  })
)

export const pluginSessionHistoryInvocationSchema = lazyZodSchema(() =>
  z.strictObject({
    consentFingerprint: z.string().min(1).max(256),
    devChangeCount: z.number().int().nonnegative().optional(),
    session: pluginHistorySelectionSchema
  })
)

export type PluginSessionHistoryInvocation = z.infer<typeof pluginSessionHistoryInvocationSchema>
