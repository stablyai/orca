import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { WorktreeStatus } from '../worktree/row-display/worktree-status-rollup'
import type { BotRowLine } from './bot-row-line'
import type { BotRowLimit } from './bot-usage-limit-stop'

const MAX_CARDS = 500
const MAX_GROUPS = 500
const MAX_ID = 4_096
const MAX_TEXT = 8_192
// A bot's uploaded picture travels as a data URL; mascots are short asset URLs.
const MAX_AVATAR_SRC = 2 * 1024 * 1024

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Lazy: the main process builds these only once a Bots board pop-out relays through it.
const BotBoardSnapshotSchema = lazyZodSchema(() => {
  const id = z.string().min(1).max(MAX_ID)
  const text = z.string().max(MAX_TEXT)
  const at = z.number().finite().nonnegative()
  const card = z.object({
    key: id,
    hostId: id,
    botId: id,
    name: text,
    avatarSrc: z.string().max(MAX_AVATAR_SRC).nullable(),
    avatarFallback: z.string().max(64),
    lane: z.enum(['needsYou', 'working', 'waiting']),
    unread: z.boolean(),
    paused: z.boolean(),
    down: z.enum(['connecting', 'offline']).nullable(),
    status: z.custom<WorktreeStatus>((value) => typeof value === 'string' && value.length <= 64),
    hostLabel: text.nullable(),
    groupKeys: z.array(id).max(MAX_GROUPS),
    purpose: text.nullable(),
    prompt: text.nullable(),
    reply: text.nullable(),
    exchangeAt: at.nullable(),
    ask: text.nullable(),
    action: text.nullable(),
    // The row line's own shapes; the pop-out renders them with the sidebar's component.
    line: z
      .custom<BotRowLine>((value) => isRecord(value) && typeof value.kind === 'string')
      .nullable(),
    limit: z.custom<BotRowLimit>((value) => isRecord(value) && isRecord(value.stop)).nullable(),
    lineAt: at.nullable()
  })
  return z.object({
    cards: z.array(card).max(MAX_CARDS),
    groups: z.array(z.object({ key: id, name: text })).max(MAX_GROUPS)
  })
})

export type BotBoardSnapshot = z.infer<typeof BotBoardSnapshotSchema>
export type BotBoardCard = BotBoardSnapshot['cards'][number]

export const EMPTY_BOT_BOARD_SNAPSHOT: BotBoardSnapshot = { cards: [], groups: [] }

/** The pop-out's copy of the board, or null when the main window sent something else. */
export function admitBotBoardSnapshot(value: unknown): BotBoardSnapshot | null {
  const parsed = BotBoardSnapshotSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

const BotBoardOpenArgsSchema = lazyZodSchema(() =>
  z.object({ hostId: z.string().min(1).max(MAX_ID), botId: z.string().min(1).max(MAX_ID) })
)

export type BotBoardOpenArgs = z.infer<typeof BotBoardOpenArgsSchema>

/** A card click from the pop-out, naming the bot for the main window to open. */
export function admitBotBoardOpenArgs(value: unknown): BotBoardOpenArgs | null {
  const parsed = BotBoardOpenArgsSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}
