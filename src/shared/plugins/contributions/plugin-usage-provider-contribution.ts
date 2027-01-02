import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { pluginIdSchema } from '../manifest/plugin-manifest-fields'
import { pluginFieldDoc } from '../manifest/plugin-schema-field-docs'

export const PLUGIN_USAGE_PROVIDERS_SINCE = '1.4.329'
export const PLUGIN_USAGE_PROVIDER_LIMIT = 4

export const pluginUsageProviderContributionSchema = lazyZodSchema(() =>
  z
    .strictObject({
      id: pluginIdSchema.meta(
        pluginFieldDoc('Unique provider id within the plugin.', PLUGIN_USAGE_PROVIDERS_SINCE)
      ),
      title: safePluginDisplayText(z.string().min(1).max(64)).meta(
        pluginFieldDoc('Name in the desktop usage summary and menu.', PLUGIN_USAGE_PROVIDERS_SINCE)
      )
    })
    .meta({
      id: 'UsageProviderContribution',
      description: 'A read-only usage reading provided by a trusted worker on the local desktop.'
    })
)

export type PluginUsageProviderContribution = z.infer<typeof pluginUsageProviderContributionSchema>

export const pluginUsageReportSchema = lazyZodSchema(() =>
  z.strictObject({
    id: pluginIdSchema,
    usedPercent: z.number().min(0).max(100),
    ttlMs: z.number().int().min(1000).max(3_600_000).default(300_000)
  })
)

export type PluginUsageReport = z.infer<typeof pluginUsageReportSchema>
export type PluginUsageReading = Readonly<{
  key: string
  title: string
  usedPercent: number
}>

export const PLUGIN_USAGE_CHANGED_CHANNEL = 'plugins:usageChanged'
