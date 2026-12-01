import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** A saved Codex account's id, as Orca mints them. */
export const BotCodexAccountIdSchema = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9_-]+$/)
)
