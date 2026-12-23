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

export const APP_RAIL_INTRO_ACTIONS = [
  'shown',
  'previewed',
  'kept',
  'reverted',
  'dismissed',
  'enabled_in_settings',
  'settings_opened_after_keep',
  'settings_opened_after_decline'
] as const

export const APP_RAIL_INTRO_PREVIEW_DURATION_BUCKETS = [
  'lt_10s',
  '10s_30s',
  '30s_2m',
  'gte_2m'
] as const

// The one-time intro's funnel (shown → previewed → kept/reverted, or dismissed); unsampled because each profile sends it once.
export const appRailIntroActionSchema = lazyZodSchema(() =>
  z
    .object({
      action: z.enum(APP_RAIL_INTRO_ACTIONS),
      had_unread_activity: z.boolean(),
      // Set on kept/reverted: how long the preview ran before the decision.
      preview_duration_bucket: z.enum(APP_RAIL_INTRO_PREVIEW_DURATION_BUCKETS).optional(),
      window_width_bucket: widthBucketSchema
    })
    .strict()
)
