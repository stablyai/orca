import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const CustomAgentList = lazyZodSchema(() =>
  z
    .object({
      worktree: z.string().trim().min(1).max(4096).optional()
    })
    .strict()
)

export type CustomAgentListParams = z.infer<typeof CustomAgentList>
