import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const UiRecordChatPickerUse = lazyZodSchema(() =>
  z
    .object({
      kind: z.enum(['command', 'skill']),
      name: z.string().min(1).max(200).regex(/^\S+$/),
      path: z.string().min(1).max(4096).optional(),
      projectId: z.string().min(1).max(4096).optional()
    })
    .strict()
)
