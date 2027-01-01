// The one page a view-only person reads (`bots.sharePage.read`), built on the host field by field. What
// the owner left off is absent from the answer, never sent and hidden.
import * as z from 'zod'
import { AGENT_CHAT_PERMISSION_MODES } from '../../agent-launch/permissions/agent-chat-permission-values'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { salvagingArray } from '../../validation/zod-salvage'
import { CONNECTOR_SOURCES } from '../../connectors/external-conversation-link'
import { BotAvatarColorSchema } from '../avatars/bot-avatar-color'
import { BotStoredOutfitSchema } from '../avatars/bot-avatar-outfit'

const Shown = lazyZodSchema(() => z.literal(true).optional().catch(undefined))

/** What the owner added to the page (`Bot.sharePage`). Only `true` shows a part; absent or unreadable is off. */
export const BotSharePageShowsSchema = lazyZodSchema(() =>
  z.object({
    /** The titles of its open items. */
    itemTitles: Shown,
    /** The names of its automations. */
    automations: Shown,
    /** Connected services, permission mode and who can ask. */
    access: Shown
  })
)
export type BotSharePageShows = z.infer<typeof BotSharePageShowsSchema>
export const BOT_SHARE_PAGE_PARTS = ['itemTitles', 'automations', 'access'] as const
export type BotSharePagePart = (typeof BOT_SHARE_PAGE_PARTS)[number]

/** The statuses the page counts, in the order it shows them. */
export const BOT_SHARE_PAGE_STATUSES = ['working', 'waiting', 'needs_you', 'done'] as const
export type BotSharePageStatus = (typeof BOT_SHARE_PAGE_STATUSES)[number]

/** Done counts the last this many days. */
export const BOT_SHARE_PAGE_DONE_DAYS = 7
/** At most this many titles or names a part. */
export const BOT_SHARE_PAGE_LIST_MAX = 50

export const BOT_SHARE_PAGE_SERVICES = [...CONNECTOR_SOURCES, 'google'] as const
export type BotSharePageService = (typeof BOT_SHARE_PAGE_SERVICES)[number]

const Count = lazyZodSchema(() => z.number().int().nonnegative())

/** The host answers with this parsed, which drops any field not named here. A viewer's Orca reads a newer
 *  host's the same way. */
export const BotSharePageSchema = lazyZodSchema(() =>
  z.object({
    name: z.string(),
    avatar: z.string().nullable(),
    avatarColor: BotAvatarColorSchema.optional(),
    avatarOutfit: BotStoredOutfitSchema.optional(),
    purpose: z.string().nullable(),
    /** Null when the owner's sign-in has no display name; never their email. */
    ownerName: z.string().nullable(),
    paused: z.boolean(),
    counts: z.object({ working: Count, waiting: Count, needs_you: Count, done: Count }),
    itemTitles: salvagingArray(
      z.object({ title: z.string(), status: z.enum(BOT_SHARE_PAGE_STATUSES) })
    ).optional(),
    automations: z.array(z.string()).optional(),
    access: z
      .object({
        services: salvagingArray(z.enum(BOT_SHARE_PAGE_SERVICES)),
        /** Absent: the bot's chats start on its agent's default. */
        permissionMode: z.enum(AGENT_CHAT_PERMISSION_MODES).optional().catch(undefined),
        /** Names of who can ask it from a connected service. */
        whoCanAsk: z.array(z.string())
      })
      .optional()
  })
)
export type BotSharePage = z.infer<typeof BotSharePageSchema>
