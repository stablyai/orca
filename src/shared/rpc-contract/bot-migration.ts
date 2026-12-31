import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
export const MigrationRequest = lazyZodSchema(() =>
  z
    .object({
      to: z.string().trim().min(1).max(256),
      bot: z.string().min(1).max(256).optional(),
      chat: z.string().min(1).max(256).optional(),
      includeChats: z.boolean().optional(),
      archiveLocal: z.boolean().optional()
    })
    .strict()
    .refine((p) => Boolean(p.bot || p.chat) && !(p.includeChats && p.chat))
)
export const MigrationPeer = lazyZodSchema(() => z.object({ source: z.uuid() }).strict())
export const MigrationImport = lazyZodSchema(() =>
  z.object({ source: z.uuid(), raw: z.string().max(8388608) }).strict()
)
export const MigrationReceipt = lazyZodSchema(() =>
  z.object({ botId: z.string().min(1), name: z.string().min(1), chats: z.array(z.uuid()) }).strict()
)
export type MigrationRequest = z.infer<typeof MigrationRequest>
export type MigrationReceipt = z.infer<typeof MigrationReceipt>
