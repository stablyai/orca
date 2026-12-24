// A bot's memory history: one row per change to its MEMORY.md, kept by Orca outside the bot's home.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** How long a row is kept. */
export const BOT_MEMORY_HISTORY_DAYS = 90

const BotMemoryLineSchema = lazyZodSchema(() =>
  z.object({
    line: z.string(),
    after: z.string().nullable(),
    ending: z.enum(['\n', '\r\n', '']).optional(),
    exact: z
      .object({
        row: z.number().int().nonnegative(),
        occurrence: z.number().int().nonnegative(),
        remaining: z.number().int().nonnegative(),
        placement: z.number().int().nonnegative(),
        following: z.string().nullable().optional()
      })
      .optional()
  })
)

export const BotMemoryAuthorSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    /** A chat's turn wrote it; `source` is who outside spoke in that window, null the owner. */
    z.object({ kind: z.literal('chat'), sessionId: z.string(), source: z.string().nullable() }),
    /** Orca put back what a chat's write dropped. */
    z.object({ kind: z.literal('kept'), sessionId: z.string() }),
    /** The owner, in Settings; `via` when an `orca` command that named no chat asked instead.
     *  Not a kind of its own: an older phone or desktop refuses a history holding a kind it doesn't know. */
    z.object({ kind: z.literal('owner'), via: z.literal('cli').optional() }),
    /** The bot's own Forget command, from one of its chats. */
    z.object({ kind: z.literal('bot'), sessionId: z.string() }),
    /** An Undo of row `of`. */
    z.object({ kind: z.literal('undo'), of: z.string() }),
    /** The bot's nightly Tidy-up. */
    z.object({ kind: z.literal('tidy-up') })
  ])
)

export type BotMemoryAuthor = z.infer<typeof BotMemoryAuthorSchema>

export const BotMemoryHistoryRowSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    at: z.number(),
    by: BotMemoryAuthorSchema,
    change: z.object({
      added: z.array(BotMemoryLineSchema),
      removed: z.array(BotMemoryLineSchema),
      match: z.literal('exact-line').optional(),
      exactPlacements: z
        .array(
          z.object({
            at: z.number().int().nonnegative(),
            before: z.string().nullable(),
            after: z.string().nullable()
          })
        )
        .optional()
    }),
    /** False when a line held something secret-looking: the row keeps it redacted, so Undo would
     *  write the redaction. */
    undoable: z.boolean(),
    // Older hosts must not undo an exact change using their word-based matching.
    exactUndoable: z.boolean().optional()
  })
)

export type BotMemoryHistoryRow = z.infer<typeof BotMemoryHistoryRowSchema>

export function canUndoBotMemoryHistoryRow(row: BotMemoryHistoryRow): boolean {
  return row.change.match === 'exact-line' ? row.exactUndoable === true : row.undoable
}

/** A row as Settings shows it, with the chat it came from named. */
export type BotMemoryHistoryView = BotMemoryHistoryRow & { chat: string | null }
