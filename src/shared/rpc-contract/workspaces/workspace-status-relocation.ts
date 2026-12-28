import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { WorkspaceStatusDefinition } from '../../worktree/types'

// Send the destination only inside the condition so an older host cannot apply it unconditionally.
export const WorkspaceStatusRelocation = lazyZodSchema(() =>
  z.object({
    operationId: z.string().uuid().optional(),
    from: z.string().min(1),
    revision: z.number().int().nonnegative().optional(),
    to: z.string().min(1),
    catalogOnOwner: z.boolean().optional(),
    instanceId: z.string().optional(),
    createdAt: z.number().optional()
  })
)

export type WorkspaceStatusRelocation = z.infer<typeof WorkspaceStatusRelocation>

export function assertRelocationDestination(
  move: WorkspaceStatusRelocation,
  statuses: readonly WorkspaceStatusDefinition[] | undefined
): void {
  if (move.catalogOnOwner && !statuses?.some(({ id }) => id === move.to)) {
    throw new Error('Workspace status destination is no longer available')
  }
}
