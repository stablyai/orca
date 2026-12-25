import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isWorkspaceKey } from '../../workspace/identity/workspace-scope'
import type { CrossStoreParentRef } from '../../worktree/lineage-types'
import type { WorkspaceBotOwner } from '../../worktree/types'

/** A parent in another Orca store, named by that store's verified installationId. */
export const CrossStoreParentRefSchema: z.ZodType<CrossStoreParentRef> = lazyZodSchema(() =>
  z.object({
    installationId: z.string().min(1),
    workspaceKey: z.string().refine(isWorkspaceKey, 'Invalid parent workspace key'),
    instanceId: z.string().min(1),
    botOwned: z.literal(true).optional()
  })
)

/** Durable bot ownership sent across paired stores; older hosts strip it silently. */
export const WorkspaceBotOwnerSchema: z.ZodType<WorkspaceBotOwner> = lazyZodSchema(() =>
  z.object({
    installationId: z.string().min(1),
    botId: z.string().min(1),
    how: z.enum(['created', 'handed-over']),
    placement: z.literal('top-level').optional(),
    originChatSessionId: z.string().min(1).optional()
  })
)
