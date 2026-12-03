// A bot's own environment variables: names and rules both the host and its clients check.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { BOT_TOOL_ENV_NAME_PATTERN } from '../bot-tools'

export const BOT_ENV_MAX_VARIABLES = 64
export const BOT_ENV_MAX_VALUE_LENGTH = 32_768

// Orca sets these itself (session identity, the agent's account home, its tool relay), so a bot's
// own value would break the session or its account.
const RESERVED_NAMES = new Set(['PATH', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'NO_PROXY'])
const RESERVED_PREFIX = 'ORCA_'

/** Upper-cased: Windows reads variable names without case. */
export function isReservedBotEnvName(key: string): boolean {
  const upper = key.toUpperCase()
  return upper.startsWith(RESERVED_PREFIX) || RESERVED_NAMES.has(upper)
}

const Key = lazyZodSchema(() =>
  z
    .string()
    .regex(
      BOT_TOOL_ENV_NAME_PATTERN,
      'A variable name is letters, digits and _, not starting with a digit'
    )
    .max(128)
    .refine((key) => !isReservedBotEnvName(key), 'Orca sets this variable itself')
    // A plain object can't hold this name as its own key, so the saved set would silently drop it.
    .refine((key) => key !== '__proto__', 'This name can’t be used')
)

/** One saved row: a new value, or `keep` to leave the stored value as it is. */
export const BotEnvRowSchema = lazyZodSchema(() =>
  z.union([
    z.strictObject({
      key: Key,
      value: z
        .string()
        .min(1, 'Enter a value, or remove the row')
        .max(BOT_ENV_MAX_VALUE_LENGTH)
        .refine((value) => !value.includes('\0'), 'A value can’t contain a NUL character')
    }),
    z.strictObject({ key: Key, keep: z.literal(true) })
  ])
)
export type BotEnvRow = z.infer<typeof BotEnvRowSchema>

/** The whole set a save replaces the bot's variables with; a name appears once, whatever its case. */
export const BotEnvRowsSchema = lazyZodSchema(() =>
  z
    .array(BotEnvRowSchema)
    .max(BOT_ENV_MAX_VARIABLES)
    .refine(
      (rows) => new Set(rows.map((row) => row.key.toUpperCase())).size === rows.length,
      'Each variable name appears once'
    )
)

/** What a client sees of a saved variable: its name, never its value. */
export type BotEnvName = { key: string; configured: true }
