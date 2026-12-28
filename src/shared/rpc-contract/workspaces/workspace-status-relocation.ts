import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// Send the destination only inside the condition so an older host cannot apply it unconditionally.
export const WorkspaceStatusRelocation = lazyZodSchema(() =>
  z.object({
    from: z.string().min(1),
    to: z.string().min(1),
    instanceId: z.string().optional(),
    createdAt: z.number().optional()
  })
)

export type WorkspaceStatusRelocation = z.infer<typeof WorkspaceStatusRelocation>
