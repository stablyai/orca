import { z } from 'zod'
import { pluginIdSchema } from '../manifest/plugin-manifest-fields'
import { pluginUsageProviderPatchSchema } from '../contributions/plugin-usage-provider-contribution'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const usageProviderUpdateParams = lazyZodSchema(() =>
  z.strictObject({
    id: pluginIdSchema,
    ...pluginUsageProviderPatchSchema.shape
  })
)
const usageProviderUpdateResult = lazyZodSchema(() => z.object({ ok: z.literal(true) }))

/** The plugin's own usage providers; spread into PLUGIN_WORKER_ACTIONS_API. */
export const PLUGIN_USAGE_PROVIDER_API = {
  'usageProvider.update': spec({
    summary:
      "Publishes a reading for one of the plugin's `contributes.usageProviders` (named by `id`) so Orca renders it alongside built-in providers in the status bar Usage area and popover. Desktop app only; lasts until Orca restarts, and is cleared when the plugin is disabled or updated.",
    since: 12,
    scope: 'plugin-private',
    capability: null,
    // Why not audited: it only updates the plugin's own usage reading, possibly every few minutes.
    mutation: false,
    surfaces: WORKER_ONLY,
    params: usageProviderUpdateParams,
    result: usageProviderUpdateResult
  })
}
