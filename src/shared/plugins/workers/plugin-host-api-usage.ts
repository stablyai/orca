import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { pluginUsageReportSchema } from '../contributions/plugin-usage-provider-contribution'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

const result = lazyZodSchema(() => z.object({ ok: z.literal(true) }))

export const PLUGIN_USAGE_API = {
  'usage.publish': spec({
    summary:
      'Publishes the used percentage (0 to 100) of one of this worker’s declared `contributes.usageProviders`. Desktop only. `ttlMs` defaults to five minutes (one second to one hour). The reading disappears on expiry or when the worker stops.',
    since: 12,
    scope: 'plugin-private',
    capability: null,
    mutation: false,
    surfaces: WORKER_ONLY,
    params: pluginUsageReportSchema,
    result
  })
}
