import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const DEFAULT_BOT_QUOTA_PAUSE_PERCENT = 1
export const BotQuotaPausePercentSchema = lazyZodSchema(() => z.number().int().min(1).max(100))
