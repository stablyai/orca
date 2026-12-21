import * as z from 'zod'
import { normalizedExecutionHostIdSchema } from '../../execution-host/execution-host-id-schema'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { salvagedOptional } from '../../validation/zod-salvage'

const WorkspaceCreationSchema = lazyZodSchema(() =>
  z.object({
    repoId: z.string(),
    hostId: salvagedOptional('hostId', normalizedExecutionHostIdSchema),
    /** Set after persistence, before announcement; readers listing this workspace replace its creation without a gap or duplicate. */
    worktreeId: z.string().optional()
  })
)

/** Host-running creations by creationId; window preflight stays in its pending layer. */
export const WorkspaceCreationsSnapshotSchema = lazyZodSchema(() =>
  z.object({
    revision: z.number(),
    creations: z.record(z.string(), WorkspaceCreationSchema)
  })
)

export type WorkspaceCreation = z.infer<typeof WorkspaceCreationSchema>
export type WorkspaceCreationsSnapshot = z.infer<typeof WorkspaceCreationsSnapshotSchema>
