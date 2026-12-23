import { z } from 'zod'
import { isAiVaultAgent } from '../../ai-vault/contracts/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { pluginAgentSessionIdSchema } from './plugin-host-api-panel-methods'
import { pluginWorkspaceIdSchema } from './plugin-host-api-workspace-methods'

// workspace.list can fall back to a path-bearing worktree id. Never send that fallback.
export const pluginHistoryWorkspaceIdSchema = lazyZodSchema(() =>
  pluginWorkspaceIdSchema.regex(/^(?:folder:|identity:wt2:local:)[\w.~-]+$/)
)

const opaqueSessionId = lazyZodSchema(() =>
  pluginAgentSessionIdSchema.refine((id) => !/[\\/%]/.test(id))
)

/** The row id can itself be an Orca journal id. A known native owner takes precedence. */
export const pluginSessionReferenceSchema = lazyZodSchema(() =>
  z.strictObject({
    hostId: z.literal(LOCAL_EXECUTION_HOST_ID),
    agent: z.string().max(128).refine(isAiVaultAgent, 'unknown history agent'),
    sessionId: opaqueSessionId,
    chatId: opaqueSessionId.optional(),
    workspaceId: pluginHistoryWorkspaceIdSchema.nullable().optional()
  })
)

export type PluginSessionReference = z.infer<typeof pluginSessionReferenceSchema>
