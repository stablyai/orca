import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  mobileListStyleCohortSchema,
  mobileListStyleSchema
} from '../../telemetry/schemas/telemetry-mobile-list-style-event-schemas'

/** What a phone reports about its list style; its paired desktop records it under its own consent. */
export const MobileListStyleEventParams = lazyZodSchema(() =>
  z.discriminatedUnion('event', [
    z
      .object({ event: z.literal('intro_action'), action: z.enum(['shown', 'tried', 'dismissed']) })
      .strict(),
    z
      .object({
        event: z.literal('changed'),
        style: mobileListStyleSchema,
        source: z.enum(['intro_note', 'options'])
      })
      .strict(),
    z
      .object({
        event: z.literal('used'),
        style: mobileListStyleSchema,
        cohort: mobileListStyleCohortSchema
      })
      .strict()
  ])
)

export type MobileListStyleEvent = z.infer<typeof MobileListStyleEventParams>
