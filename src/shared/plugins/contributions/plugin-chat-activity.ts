import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { isSafePluginId } from '../installation/plugin-id-format'

export const CHAT_ACTIVITY_FILE = 'chat-activity.json'

export const pluginChatActivitySchema = lazyZodSchema(() => {
  const id = z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9_.-]+$/)
  const label = safePluginDisplayText(z.string().trim().min(1).max(72))
  const tool = z.strictObject({ server: id, tool: id, label, write: z.boolean().optional() })
  const context = z.strictObject({
    event: z.string().refine(isSafePluginId),
    label,
    detail: safePluginDisplayText(z.string().trim().min(1).max(320)).optional()
  })
  return z.strictObject({
    version: z.literal(1),
    glyph: z.enum(['book', 'database', 'plug']).optional(),
    tools: z.array(tool).max(64).default([]),
    contexts: z.array(context).max(16).default([])
  })
})

export type PluginChatActivity = z.infer<typeof pluginChatActivitySchema>
export type HostChatActivity = PluginChatActivity & { source: string }
