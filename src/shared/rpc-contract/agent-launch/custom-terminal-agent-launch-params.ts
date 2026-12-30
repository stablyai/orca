import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { CustomTerminalAgentIdSchema } from '../../agent-launch/catalog/custom-terminal-agent'

export const CustomTerminalAgentLaunch = lazyZodSchema(() =>
  z
    .object({
      customAgentId: CustomTerminalAgentIdSchema,
      worktree: z.string().trim().min(1).max(4096),
      surface: z.literal('terminal').optional(),
      prompt: z
        .string()
        .max(65536)
        .refine((v) => !v.includes('\0'))
        .optional(),
      cwd: z.string().min(1).max(32768).optional(),
      targetGroupId: z.string().min(1).max(128).optional(),
      presentation: z.enum(['background', 'focused']).optional()
    })
    .strict()
)

export type CustomTerminalAgentLaunchParams = z.infer<typeof CustomTerminalAgentLaunch>
