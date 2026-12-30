import * as z from 'zod'
import { BotTempRetentionDaysSchema } from '../bots/temp-files/bot-temp-files'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { requiredString } from './rpc-param-primitives'

/** Read-only metadata for a bot's dedicated temp folder and clean-up configuration. */
export const BotTempFilesInfoParams = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot id')
  })
)

/** Dry-run preview or execution of safe home-file tidying and expired temp clean-up. */
export const BotTempFilesCleanupParams = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot id'),
    /** Defaults to true (read-only preview) when omitted. */
    dryRun: z.boolean().optional(),
    /** When true, moves non-home unpinned entries from the bot home into its temp folder. */
    moveHomeClutter: z.boolean().optional(),
    /** When true, deletes expired entries from the bot temp folder older than retentionDays. */
    cleanExpiredTemp: z.boolean().optional(),
    /** Optional override for retention days during this preview or run. */
    retentionDays: BotTempRetentionDaysSchema.nullable().optional()
  })
)
