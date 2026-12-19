import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const PLUGIN_BOT_ID_MAX_LENGTH = 1024
export const PLUGIN_BOT_NAME_MAX_LENGTH = 512

/** The bot a workspace or automation belongs to; null for a person's own. */
export const pluginBotAttributionSchema = lazyZodSchema(() =>
  z
    .object({
      id: z.string().min(1).max(PLUGIN_BOT_ID_MAX_LENGTH),
      name: z.string().max(PLUGIN_BOT_NAME_MAX_LENGTH)
    })
    .strict()
)
export type PluginBotAttribution = z.output<typeof pluginBotAttributionSchema>
