// What the Bot Dock draws: each bot the main window's Bots sidebar lists, with the state that sidebar
// shows, and the pictures of bots whose picture is an upload. Main admits both from the main window
// before the dock sees them, and admits the dock's open request before the main window acts on it.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { AGENT_SESSION_RESPONSE_OPTION_ID_MAX_LENGTH } from '../agent-session/requests/prompts/agent-session-question-answer'
import { MAX_JOURNAL_KEY_COMPONENT_CHARS } from '../agent-session/journal/agent-session-journal-item-key'
import { BotAvatarColorSchema } from './bot-avatar-color'
import { BotStoredOutfitSchema } from './bot-avatar-outfit'

/** What main admits, well past any real list across hosts; the dock scrolls past what fits. */
export const BOT_DOCK_MAX_BOTS = 256

/** An uploaded picture as a data URL; anything larger is left out and the dock draws the initial. */
export const BOT_DOCK_MAX_PICTURE_LENGTH = 512 * 1024

export type BotDockSide = 'left' | 'right'

/** Collapsed, the dock is one 32px picture and its padding wide; hovered, it has room for a name. */
export const BOT_DOCK_COLLAPSED_WIDTH = 52
export const BOT_DOCK_EXPANDED_WIDTH = 236
/** With a question open, the card widens further so a long question or answer stays readable. */
export const BOT_DOCK_ASK_WIDTH = 300

/** The card's height with no question open: a 32px row per bot, 8px between them, and its 9px padding
 *  and 1px border at each end. */
export function botDockCollapsedHeight(botCount: number): number {
  return 20 + Math.max(1, botCount) * 40 - 8
}

/** An ask's id is bounded to this before it reaches the dock (boundJournalKeyComponent). */
export const BOT_DOCK_ASK_ID_MAX_LENGTH = MAX_JOURNAL_KEY_COMPONENT_CHARS

const BotDockAskSchema = lazyZodSchema(() =>
  z.object({
    /** The chat, the prompt and its revision: an answer to an older one is refused. */
    id: z.string().min(1).max(BOT_DOCK_ASK_ID_MAX_LENGTH),
    kind: z.enum(['question', 'approval']),
    text: z.string().max(500),
    detail: z.string().max(300).nullable(),
    options: z
      .array(
        z.object({
          // Any id the chat's own answer takes (Codex packs the question and label into it).
          id: z.string().min(1).max(AGENT_SESSION_RESPONSE_OPTION_ID_MAX_LENGTH),
          label: z.string().max(120),
          description: z.string().max(200).nullable()
        })
      )
      .max(6),
    /** False when one click can't answer it (several questions or picks): the dock opens Orca. */
    oneClick: z.boolean()
  })
)

export type BotDockAsk = z.infer<typeof BotDockAskSchema>

const BotDockBotSchema = lazyZodSchema(() =>
  z.object({
    hostId: z.string().min(1).max(200),
    id: z.string().min(1).max(200),
    name: z.string().max(200),
    // A picture the dock can't take draws as the initial rather than dropping every bot's state.
    avatar: z.string().max(400).nullable().catch(null),
    avatarColor: BotAvatarColorSchema.nullable().optional().catch(null),
    avatarOutfit: BotStoredOutfitSchema.nullable().optional().catch(null),
    /** The sidebar's signal: attention (Needs you, a permission or a paired server's ask), unread
     *  replies, or working; null when quiet. */
    signal: z.enum(['attention', 'unread', 'working']).nullable(),
    paused: z.boolean(),
    /** What one of its chats waits on the owner for, which the dock can answer. */
    ask: BotDockAskSchema.nullable().catch(null)
  })
)

export type BotDockBot = z.infer<typeof BotDockBotSchema>

const BotDockSnapshotSchema = lazyZodSchema(() =>
  z.object({ bots: z.array(BotDockBotSchema).max(BOT_DOCK_MAX_BOTS) })
)

export type BotDockSnapshot = z.infer<typeof BotDockSnapshotSchema>

const BotDockPicturesSchema = lazyZodSchema(() =>
  z
    .record(
      z.string().max(400),
      z.string().startsWith('data:image/').max(BOT_DOCK_MAX_PICTURE_LENGTH)
    )
    .refine((pictures) => Object.keys(pictures).length <= BOT_DOCK_MAX_BOTS)
)

/** By `botDockPictureKey`: the uploaded pictures the main window has loaded. */
export type BotDockPictures = z.infer<typeof BotDockPicturesSchema>

const BotDockOpenRequestSchema = lazyZodSchema(() =>
  z.object({
    hostId: z.string().min(1).max(200),
    id: z.string().min(1).max(200),
    /** Set from an ask: open the chat that asks it, not the bot's last tab. */
    askId: z.string().min(1).max(BOT_DOCK_ASK_ID_MAX_LENGTH).optional()
  })
)

export type BotDockOpenRequest = z.infer<typeof BotDockOpenRequestSchema>

const BotDockAnswerSchema = lazyZodSchema(() =>
  z.object({
    hostId: z.string().min(1).max(200),
    id: z.string().min(1).max(200),
    askId: z.string().min(1).max(BOT_DOCK_ASK_ID_MAX_LENGTH),
    optionId: z.string().min(1).max(AGENT_SESSION_RESPONSE_OPTION_ID_MAX_LENGTH)
  })
)

export type BotDockAnswer = z.infer<typeof BotDockAnswerSchema>

/** A bot's picture is bound to its host, the bot and the picture's version. */
export function botDockPictureKey(bot: Pick<BotDockBot, 'hostId' | 'id' | 'avatar'>): string {
  return `${bot.hostId}/${bot.id}|${bot.avatar ?? ''}`
}

export function admitBotDockSnapshot(value: unknown): BotDockSnapshot | null {
  return BotDockSnapshotSchema.safeParse(value).data ?? null
}

export function admitBotDockPictures(value: unknown): BotDockPictures | null {
  return BotDockPicturesSchema.safeParse(value).data ?? null
}

export function admitBotDockOpenRequest(value: unknown): BotDockOpenRequest | null {
  return BotDockOpenRequestSchema.safeParse(value).data ?? null
}

export function admitBotDockAnswer(value: unknown): BotDockAnswer | null {
  return BotDockAnswerSchema.safeParse(value).data ?? null
}
