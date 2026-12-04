import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const DEFAULT_BOT_QUOTA_PAUSE_PERCENT = 1
export const BotQuotaPausePercentSchema = lazyZodSchema(() => z.number().int().min(1).max(100))

export const BOT_QUOTA_AVAILABILITY = [
  'readable',
  'unsupported',
  'unmatched',
  'unavailable'
] as const
export type BotQuotaAvailability = (typeof BOT_QUOTA_AVAILABILITY)[number]
