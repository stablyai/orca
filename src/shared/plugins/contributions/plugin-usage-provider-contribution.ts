import { z, type RefinementCtx } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { pluginCommandIdSchema, pluginIdSchema } from '../manifest/plugin-manifest-fields'
import { pluginFieldDoc } from '../manifest/plugin-schema-field-docs'
import { PLUGIN_PANEL_ICONS } from './plugin-panel-contribution'

/** First release that reads `contributes.usageProviders` and `usageProvider.update`. */
export const PLUGIN_USAGE_PROVIDERS_SINCE = '1.4.334'
export const PLUGIN_USAGE_PROVIDER_LIMIT = 8
export const PLUGIN_USAGE_PROVIDER_WINDOW_LIMIT = 8
export const PLUGIN_USAGE_PROVIDER_NAME_MAX_LENGTH = 64
export const PLUGIN_USAGE_PROVIDER_WINDOW_LABEL_MAX_LENGTH = 40
export const PLUGIN_USAGE_PROVIDER_DETAIL_MAX_LENGTH = 256
export const PLUGIN_USAGE_PROVIDER_ERROR_MAX_LENGTH = 256

const SINCE = PLUGIN_USAGE_PROVIDERS_SINCE

export const PLUGIN_USAGE_PROVIDER_STATUSES = [
  'idle',
  'fetching',
  'ok',
  'error',
  'unavailable'
] as const

export const PLUGIN_USAGE_PROVIDER_FAILURE_KINDS = [
  'network',
  'server',
  'parse',
  'rate-limited',
  'missing-credentials',
  'usage-unavailable',
  'unknown'
] as const

export const pluginUsageProviderContributionSchema = lazyZodSchema(() =>
  z
    .object({
      id: pluginIdSchema.meta(
        pluginFieldDoc(
          "Provider id, unique among this plugin's usage providers; `usageProvider.update` names it.",
          SINCE,
          ['opendesign']
        )
      ),
      name: safePluginDisplayText(
        z.string().min(1).max(PLUGIN_USAGE_PROVIDER_NAME_MAX_LENGTH)
      ).meta(
        pluginFieldDoc('Display name shown in the Usage area and popover.', SINCE, ['OpenDesign'])
      ),
      icon: z
        .enum(PLUGIN_PANEL_ICONS)
        .optional()
        .meta(
          pluginFieldDoc('Icon shown beside the provider name, from the panel icon set.', SINCE, [
            'gauge'
          ])
        ),
      estimated: z
        .boolean()
        .optional()
        .meta(
          pluginFieldDoc(
            'Marks unofficial or estimated readings so Orca distinguishes them from authoritative provider APIs.',
            SINCE
          )
        ),
      refreshCommand: pluginCommandIdSchema
        .optional()
        .meta(
          pluginFieldDoc(
            'Id of a command this plugin contributes in `contributes.commands`, run when the user refreshes usage.',
            SINCE,
            ['refresh']
          )
        )
    })
    .strict()
    .meta({
      id: 'UsageProviderContribution',
      description:
        'A usage provider shown alongside built-in providers in the status bar Usage area and popover. Requires `trusted-worker` with `main`; the worker publishes readings with `usageProvider.update`.'
    })
)

export type PluginUsageProviderContribution = z.infer<typeof pluginUsageProviderContributionSchema>

export const pluginUsageProviderWindowSchema = lazyZodSchema(() =>
  z.strictObject({
    label: safePluginDisplayText(
      z.string().min(1).max(PLUGIN_USAGE_PROVIDER_WINDOW_LABEL_MAX_LENGTH)
    ),
    /** Percentage of the window consumed (0–100). */
    usedPercent: z.number().finite().min(0).max(100),
    /** Window duration in minutes (e.g. 300 for 5h, 10080 for 7d). */
    windowMinutes: z.number().int().min(0).max(525_600).optional(),
    /** Unix ms timestamp when the window resets, if known. */
    resetsAt: z.number().finite().int().positive().nullable().optional(),
    /** Optional human-readable reset description. */
    resetDescription: safePluginDisplayText(z.string().max(64)).nullable().optional()
  })
)

export type PluginUsageProviderWindow = z.infer<typeof pluginUsageProviderWindowSchema>

/** What `usageProvider.update` publishes for a contributed usage provider. */
export const pluginUsageProviderPatchSchema = lazyZodSchema(() =>
  z.strictObject({
    status: z.enum(PLUGIN_USAGE_PROVIDER_STATUSES).optional(),
    planType: safePluginDisplayText(z.string().max(64)).nullable().optional(),
    windows: z
      .array(pluginUsageProviderWindowSchema)
      .max(PLUGIN_USAGE_PROVIDER_WINDOW_LIMIT)
      .optional(),
    detail: safePluginDisplayText(z.string().max(PLUGIN_USAGE_PROVIDER_DETAIL_MAX_LENGTH))
      .nullable()
      .optional(),
    error: safePluginDisplayText(z.string().max(PLUGIN_USAGE_PROVIDER_ERROR_MAX_LENGTH))
      .nullable()
      .optional(),
    failureKind: z.enum(PLUGIN_USAGE_PROVIDER_FAILURE_KINDS).nullable().optional(),
    updatedAt: z.number().finite().int().nonnegative().optional(),
    estimated: z.boolean().optional(),
    visible: z.boolean().optional()
  })
)

export type PluginUsageProviderPatch = z.infer<typeof pluginUsageProviderPatchSchema>

export function validatePluginUsageProviders(
  contributes: {
    commands: readonly { id: string }[]
    usageProviders: readonly { id: string; refreshCommand?: string }[]
  },
  ctx: RefinementCtx
): void {
  const ids = new Set<string>()
  const commands = new Set(contributes.commands.map((command) => command.id))
  for (const [index, provider] of contributes.usageProviders.entries()) {
    if (ids.has(provider.id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['contributes', 'usageProviders', index],
        message: `duplicate usageProviders id: ${provider.id}`
      })
    }
    ids.add(provider.id)
    if (provider.refreshCommand !== undefined && !commands.has(provider.refreshCommand)) {
      ctx.addIssue({
        code: 'custom',
        path: ['contributes', 'usageProviders', index, 'refreshCommand'],
        message: `unknown contributed command: ${provider.refreshCommand}`
      })
    }
  }
}
