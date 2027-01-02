// What a person a bot is shared with may do with it: the level their own share has, or Member for one
// who has it because the whole team does. Once the levels are released, a role in the team console gives
// no level on any bot.
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isBotLevelsReleased } from './bot-levels-release'

/** Roles as the team console names them. */
export const TEAM_ROLES = ['owner', 'admin', 'member'] as const
export type TeamRole = (typeof TEAM_ROLES)[number]

/** "Everyone on the team" for one bot, while it is on. */
export const BotTeamSchema = lazyZodSchema(() =>
  z.object({
    /** Makes the ids of this team's shares, so a later one never takes up an earlier one's. */
    key: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    orgId: z.string().min(1),
    teamName: z.string(),
    /** The bot's owner: another account signed in here says nothing about their team. */
    ownerId: z.string().min(1),
    /** When `people` was read. */
    readAt: z.number(),
    /** When the team first said its owner isn't on it; absent after a good read. */
    notOnItSince: z.number().optional(),
    /** Everybody on it but the owner, as last read. */
    people: z.array(
      z.object({
        accountId: z.string().min(1),
        /** Absent when it is none a share could hold. */
        email: z.string().optional(),
        name: z.string().optional(),
        /** Makes the id they are offered the bot under: new each time they come to the team, or lose a
         *  share by hand, so an answer to an earlier offer never counts for a later one. */
        offer: z.string().optional(),
        // A role this Orca doesn't know allows the least.
        role: z.enum(TEAM_ROLES).catch('member')
      })
    )
  })
)
export type BotTeam = z.infer<typeof BotTeamSchema>

/** A share a person has through the team alone, by its id: it gives nothing without that team's entry. */
export const isTeamShareId = (shareId: string): boolean => shareId.startsWith('team-')
export const teamShareIdPrefix = (teamKey: string): string => `team-${teamKey}-`

/** A person's level on one bot. An Admin changes it, a Member uses it; its owner has no share. */
export const BOT_SHARE_LEVELS = ['member', 'admin'] as const
export type BotShareLevel = (typeof BOT_SHARE_LEVELS)[number]

/** The level a share gives by itself. One saved before levels is a Member's until the owner makes them
 *  an Admin; undefined for one that stands on the team alone. With a level the share is the person's,
 *  whatever its id says: a new id would make them accept the bot again. */
export const botShareOwnLevel = (share: {
  shareId: string
  level?: BotShareLevel
}): BotShareLevel | undefined =>
  share.level ??
  (isTeamShareId(share.shareId) ? undefined : isBotLevelsReleased() ? 'member' : 'admin')

/** `full`: an Admin's, use the bot and change it. `member`: use it only.
 *  `paused`: nothing until the team's list can be read again. `none`: nothing. */
export type BotShareAccess = 'full' | 'member' | 'paused' | 'none'

/** The viewer's part of a shared bot (`Bot.shareViewer`); an older host sends neither, and gives full access. */
export const BotShareViewerRoleFields = {
  /** Only `member` limits what the app offers. Absent for one added by hand until the levels are released. */
  role: lazyZodSchema(() => z.enum(TEAM_ROLES).optional().catch(undefined)),
  /** This viewer leaves Telegram, Lark and plugin apps to the owner; absent on the owner's own views. */
  ownerConnects: lazyZodSchema(() => z.literal(true).optional().catch(undefined)),
  /** Sent to a Member who had the bot before there were levels: whether they still have to hear of it. */
  levelsNews: lazyZodSchema(() => z.enum(['new', 'seen']).optional().catch(undefined)),
  /** Its owner asks this viewer to be the owner. `installationId`: the computer the bot is on. */
  ownerOffer: lazyZodSchema(() =>
    z
      .object({
        id: z.string(),
        orgId: z.string(),
        orgName: z.string().optional(),
        ownerId: z.string(),
        installationId: z.string()
      })
      .optional()
      .catch(undefined)
  ),
  /** Who can change the bot, by name; sent to a Member. */
  admins: lazyZodSchema(() => z.array(z.string()).optional().catch(undefined)),
  /** Sent to an Admin, by share: the Members added by hand who can get the bot again through the team. */
  teamHasToo: lazyZodSchema(() => z.array(z.string()).optional().catch(undefined))
}

/** A Member's refused call: RPC code `forbidden`, which older apps know, with this as its `data`. */
export const BOT_MEMBER_REFUSED = 'bot_member_refused'
const BotMemberRefusalSchema = lazyZodSchema(() =>
  z.object({ reason: z.literal(BOT_MEMBER_REFUSED), admins: z.array(z.string()) })
)
export type BotMemberRefusal = z.infer<typeof BotMemberRefusalSchema>

/** The refusal in an RPC error's `data`; null when it was refused for something else. */
export function readBotMemberRefusal(data: unknown): BotMemberRefusal | null {
  return BotMemberRefusalSchema.safeParse(data).data ?? null
}

export function botMemberRefusalText(admins: readonly string[]): string {
  return admins.length > 0
    ? `Only an Admin can do this. Ask ${admins.join(' or ')}.`
    : 'Only an Admin can do this.'
}

/** Every call of a paused share is refused with code `forbidden` and `data: { reason }` of this. */
export const BOT_TEAM_PAUSED = 'bot_team_paused'
export const BOT_TEAM_PAUSED_TEXT =
  "This agent's computer can't check your team right now. You can use it again once it can."
/** Why, once the team has said its owner isn't on it: by name, for the words an app says. */
export const BotOwnerLeft = lazyZodSchema(() =>
  z.object({ owner: z.string().min(1), team: z.string().min(1), bot: z.string().min(1) })
)
export type BotOwnerLeft = z.infer<typeof BotOwnerLeft>
const BotTeamPausedSchema = lazyZodSchema(() =>
  z.object({
    reason: z.literal(BOT_TEAM_PAUSED),
    // `endsInMs`: when the sharing ends for it, unless the owner is back on the team by then.
    ownerLeft: BotOwnerLeft.extend({ endsInMs: z.number().nonnegative() })
      .optional()
      .catch(undefined)
  })
)
export type BotTeamPausedRefusal = z.infer<typeof BotTeamPausedSchema>
export function readBotTeamPausedRefusal(data: unknown): BotTeamPausedRefusal | null {
  return BotTeamPausedSchema.safeParse(data).data ?? null
}
