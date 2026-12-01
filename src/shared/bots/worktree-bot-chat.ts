import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const WorktreeBotChatSchema = lazyZodSchema(() =>
  z.object({
    homeWorkspaceId: z.string().regex(/^folder:.+/),
    homeInstallationId: z.string().min(1),
    chatId: z.string().min(1).nullable()
  })
)

export type WorktreeBotChat = z.infer<typeof WorktreeBotChatSchema>
