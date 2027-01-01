import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { PLUGIN_DECLARATIVE_TONES } from '../declarative/plugin-declarative-prop-schemas'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { pluginIdSchema } from '../manifest/plugin-manifest-fields'

export const pluginPanelBadgeParams = lazyZodSchema(() =>
  z.union([
    z.strictObject({
      id: pluginIdSchema,
      label: safePluginDisplayText(z.string().trim().min(1).max(160)).trim().min(1),
      count: z.number().int().min(1).max(999999).optional(),
      tone: z.enum(PLUGIN_DECLARATIVE_TONES).optional()
    }),
    z.strictObject({ id: pluginIdSchema })
  ])
)

export type PluginPanelBadgeParams = z.infer<typeof pluginPanelBadgeParams>
export type PluginPanelBadge = Omit<Extract<PluginPanelBadgeParams, { label: string }>, 'id'>
export type PluginPanelBadges = Readonly<Record<string, Readonly<Record<string, PluginPanelBadge>>>>
