import * as z from 'zod'
import { MuseQuotaProbeSettingsSchema } from '../agent-usage/rate-limits/muse-quota-probe-settings'
export { DEFAULT_MUSE_QUOTA_PROBE_SETTINGS } from '../agent-usage/rate-limits/muse-quota-probe-settings'

export function withMuseProbeHostSchema<T extends z.ZodRawShape>(shape: T) {
  return z.object({ ...shape, museQuotaProbe: MuseQuotaProbeSettingsSchema })
}
