import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Logical (CSS px) width buckets aligned to common laptop/desktop breakpoints; buckets keep cardinality low. */
export const APP_RAIL_WIDTH_BUCKETS = [
  'lt_1280',
  '1280_1439',
  '1440_1679',
  '1680_1919',
  '1920_2559',
  'gte_2560'
] as const

const widthBucketSchema = lazyZodSchema(() => z.enum(APP_RAIL_WIDTH_BUCKETS))

// Fired only on an explicit hide/unhide click, never on hover peeks; the renderer samples a fifth of launches.
export const appRailAutoHideToggledSchema = lazyZodSchema(() =>
  z
    .object({
      auto_hide: z.boolean(),
      source: z.enum(['hide_handle', 'customize_menu']),
      window_width_bucket: widthBucketSchema,
      screen_width_bucket: widthBucketSchema,
      sample_rate: z.literal(0.2)
    })
    .strict()
)
