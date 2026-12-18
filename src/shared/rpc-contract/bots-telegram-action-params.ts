// `bots.telegram.post|attach|react|edit|delete|pin|check|find`: a bot's own Telegram messages.
import * as z from 'zod'
import { CONNECTOR_REPLY_MAX_FILES } from '../connector-action-contract'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

// owner, @username, a name, a chat id, or a ref; the host resolves it against who the owner allowed.
const Target = lazyZodSchema(() => z.string().trim().min(1).max(256))
const Text = lazyZodSchema(() => z.string().min(1).max(40_000))
const Topic = lazyZodSchema(() => z.number().int().positive().max(Number.MAX_SAFE_INTEGER))
// Read from this host's disk, as `orca bot reply --file` is.
const LocalFile = lazyZodSchema(() =>
  z.object({ path: z.string().min(1), name: z.string().min(1).max(255) })
)

export const BotTelegramPost = lazyZodSchema(() =>
  z.object({
    target: Target.optional(),
    text: Text,
    files: z.array(LocalFile).min(1).max(CONNECTOR_REPLY_MAX_FILES).optional(),
    topic: Topic.optional()
  })
)
export const BotTelegramAttach = lazyZodSchema(() =>
  z.object({
    target: Target.optional(),
    file: LocalFile,
    text: Text.optional(),
    topic: Topic.optional()
  })
)
export const BotTelegramReact = lazyZodSchema(() =>
  z.object({
    ref: Target,
    emoji: z.string().trim().min(1).max(32),
    remove: z.literal(true).optional()
  })
)
export const BotTelegramEdit = lazyZodSchema(() => z.object({ ref: Target, text: Text }))
export const BotTelegramDelete = lazyZodSchema(() => z.object({ ref: Target }))
export const BotTelegramPin = lazyZodSchema(() =>
  z.object({ ref: Target, unpin: z.literal(true).optional() })
)
export const BotTelegramCheck = lazyZodSchema(() => z.object({ target: Target.optional() }))
export const BotTelegramFind = lazyZodSchema(() =>
  z.object({ query: z.string().trim().max(200).optional() })
)
