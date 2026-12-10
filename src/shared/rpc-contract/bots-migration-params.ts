import * as z from 'zod'
import { BOT_AGENTS } from '../bot-types'
import { BotMigrationBundleV1Schema } from '../bots/bot-migration-bundle'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const BotMigrationExportParams = lazyZodSchema(() =>
  z.strictObject({
    bot: z.string().trim().min(1).max(200),
    maxFileBytes: z
      .number()
      .int()
      .positive()
      .max(64 * 1024 * 1024)
      .optional()
  })
)

export const BotMigrationImportParams = lazyZodSchema(() =>
  z.strictObject({
    bundle: BotMigrationBundleV1Schema,
    name: z.string().trim().min(1).max(200).optional(),
    agent: z.enum(BOT_AGENTS).optional(),
    enableAutomations: z.boolean().optional(),
    dryRun: z.boolean().optional(),
    noHandoff: z.boolean().optional()
  })
)
