// What an owner chat's turns hear of the bot's other work: everything (`all`, the default), only this
// chat's own items (`own`), or nothing (`none`). A bot-wide default, and a choice per chat over it.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const BOT_CHAT_CONTEXT_SCOPES = ['all', 'own', 'none'] as const
export type BotChatContextScope = (typeof BOT_CHAT_CONTEXT_SCOPES)[number]

/** Chats with their own choice, kept per bot; the oldest choice goes first past this. */
export const BOT_CHAT_CONTEXT_MAX_CHATS = 200

export const BotChatContextSchema = lazyZodSchema(() =>
  z.object({
    /** Absent is `all`. */
    default: z.enum(BOT_CHAT_CONTEXT_SCOPES).optional().catch(undefined),
    /** By chat root id (what `orca bot chats` lists), newest choice last. */
    chats: z
      .array(
        z.object({
          chatId: z.string().min(1).max(256),
          scope: z.enum(BOT_CHAT_CONTEXT_SCOPES)
        })
      )
      .max(BOT_CHAT_CONTEXT_MAX_CHATS)
      .optional()
      .catch(undefined)
  })
)
export type BotChatContext = z.infer<typeof BotChatContextSchema>

/** `bots.chats.context`'s answer. */
export type BotChatContextResult = {
  bot: string
  /** The bot's default for chats without their own choice. */
  botDefault: BotChatContextScope
  /** Absent with `botDefault`. */
  chat?: {
    id: string
    /** What it hears now. */
    scope: BotChatContextScope
    /** Its own choice; null when it follows the bot's default. */
    own: BotChatContextScope | null
  }
}

export const isBotChatContextScope = (value: string): value is BotChatContextScope =>
  BOT_CHAT_CONTEXT_SCOPES.some((scope) => scope === value)

/** The chat's own choice, else the bot's default, else `all`. */
export function botChatContextScope(
  context: BotChatContext | undefined,
  chatId: string
): BotChatContextScope {
  return (
    context?.chats?.find((entry) => entry.chatId === chatId)?.scope ?? context?.default ?? 'all'
  )
}

/** The chat's own choice; null when it follows the bot's default. */
export function botChatOwnContextScope(
  context: BotChatContext | undefined,
  chatId: string
): BotChatContextScope | null {
  return context?.chats?.find((entry) => entry.chatId === chatId)?.scope ?? null
}

/** `scope` null clears the choice. Undefined when nothing is left to keep, so the field drops. */
export function withBotChatContext(
  context: BotChatContext | undefined,
  change:
    | { default: BotChatContextScope | null }
    | { chatId: string; scope: BotChatContextScope | null }
): BotChatContext | undefined {
  let base = context?.default
  let chats = context?.chats ?? []
  if ('default' in change) {
    base = change.default === null || change.default === 'all' ? undefined : change.default
  } else {
    chats = chats.filter((entry) => entry.chatId !== change.chatId)
    if (change.scope !== null) {
      chats = [...chats, { chatId: change.chatId, scope: change.scope }].slice(
        -BOT_CHAT_CONTEXT_MAX_CHATS
      )
    }
  }
  if (base === undefined && chats.length === 0) {
    return undefined
  }
  return { ...(base ? { default: base } : {}), ...(chats.length > 0 ? { chats } : {}) }
}
