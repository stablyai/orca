// Days an untouched item waits before the Items tab moves it to Stale, or never.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Its choices in order, as Settings offers them. */
export const BOT_ITEMS_STALE_CHOICES = [3, 5, 7, 14, 'never'] as const
export const BotItemsStaleSchema = lazyZodSchema(() =>
  z.union([z.literal(3), z.literal(5), z.literal(7), z.literal(14), z.literal('never')])
)
export type BotItemsStale = z.infer<typeof BotItemsStaleSchema>
