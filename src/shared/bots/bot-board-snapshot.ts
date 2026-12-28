import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { WorktreeStatus } from '../worktree/row-display/worktree-status-rollup'
import { CONNECTOR_SOURCES } from '../connectors/external-conversation-link'

/** At most this many cards travel; a larger roster's pop-out shows its first cards. */
export const BOT_BOARD_MAX_CARDS = 2_000
const MAX_GROUPS = 2_000
const MAX_ID = 4_096
/** Card text is clipped to this before it travels. */
export const BOT_BOARD_MAX_TEXT = 8_192
/** A larger picture travels as no picture: the card shows the bot's initial. */
export const BOT_BOARD_MAX_AVATAR_SRC = 4 * 1024 * 1024

// Lazy: the main process builds these only once a Bots board pop-out relays through it.
const BotBoardSnapshotSchema = lazyZodSchema(() => {
  const id = z.string().min(1).max(MAX_ID)
  const text = z.string().max(BOT_BOARD_MAX_TEXT)
  const at = z.number().finite().nonnegative()
  const count = z.number().int().nonnegative()
  const place = z.object({ source: z.enum(CONNECTOR_SOURCES).nullable(), label: text })
  // Every row line shape, field by field: the pop-out renders them as text.
  const line = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('paused') }),
    z.object({ kind: z.literal('permissionNeeded') }),
    z.object({ kind: z.literal('reading') }),
    z.object({ kind: z.literal('replying'), place: place.nullable() }),
    z.object({ kind: z.literal('activity'), place: place.nullable(), text, at: at.nullable() }),
    z.object({ kind: z.literal('needYouElsewhere'), count }),
    z.object({ kind: z.literal('workingElsewhere'), count }),
    z.object({
      kind: z.literal('wait'),
      wait: z.object({ label: text, by: at.optional() }),
      more: count
    })
  ])
  const card = z.object({
    key: id,
    hostId: id,
    botId: id,
    name: text,
    avatarSrc: z.string().max(BOT_BOARD_MAX_AVATAR_SRC).nullable(),
    avatarFallback: z.string().max(64),
    lane: z.enum(['needsYou', 'working', 'waiting']),
    unread: z.boolean(),
    paused: z.boolean(),
    down: z.enum(['connecting', 'offline', 'full']).nullable(),
    status: z.custom<WorktreeStatus>((value) => typeof value === 'string' && value.length <= 64),
    hostLabel: text.nullable(),
    groupKeys: z.array(id).max(MAX_GROUPS),
    purpose: text.nullable(),
    prompt: text.nullable(),
    reply: text.nullable(),
    exchangeAt: at.nullable(),
    ask: text.nullable(),
    action: text.nullable(),
    line: line.nullable(),
    limit: z
      .object({ place: text.nullable(), stop: z.object({ at, auto: z.boolean() }) })
      .nullable(),
    lineAt: at.nullable()
  })
  return z.object({
    cards: z.array(card).max(BOT_BOARD_MAX_CARDS),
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

/** Text clipped to what a card carries. */
export function clipBotBoardText(value: string): string {
  return value.length > BOT_BOARD_MAX_TEXT ? `${value.slice(0, BOT_BOARD_MAX_TEXT - 1)}…` : value
}

export type BotBoardOpenArgs = z.infer<typeof BotBoardOpenArgsSchema>

/** A card click from the pop-out, naming the bot for the main window to open. */
export function admitBotBoardOpenArgs(value: unknown): BotBoardOpenArgs | null {
  const parsed = BotBoardOpenArgsSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}
