import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const CustomCliAgentLaunch = lazyZodSchema(() =>
  z
    .object({
      /** Custom CLI agent id or unique name from Settings → Agents on the execution host. */
      agent: z.string().trim().min(1).max(80),
      worktree: z.string().trim().min(1).max(4096),
      prompt: z
        .string()
        .max(65_536)
        .refine((value) => !value.includes('\0'))
        .optional(),
      presentation: z.enum(['background', 'focused']).optional()
    })
    .strict()
)

export type CustomCliAgentLaunchParams = z.infer<typeof CustomCliAgentLaunch>
