// What a person a bot is shared with may do with it. A bot shared by hand gives everything its share
// gives today; one shared with the whole team gives what the person's role in the team console says.
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Roles as the team console names them. */
export const TEAM_ROLES = ['owner', 'admin', 'member'] as const
export type TeamRole = (typeof TEAM_ROLES)[number]

/** Where a share comes from. A share with none saved was made by hand. */
export const BotShareOriginSchema = lazyZodSchema(() =>
  z.object({
    from: z.literal('team'),
    orgId: z.string().min(1).max(128),
    // A role this Orca doesn't know allows the least.
    role: z.enum(TEAM_ROLES).catch('member'),
    /** The person had this share by hand first: when the team's sharing ends it stays, without this
     *  entry, and gives what it gave before. */
    byHandBefore: z.literal(true).optional(),
    /** The team's list can't be read, so nobody knows whether they are still in it: no access until
     *  it can. Someone shared by hand first keeps their last role, never more. */
    paused: z.literal(true).optional()
  })
)
export type BotShareOrigin = z.infer<typeof BotShareOriginSchema>

/** `full`: use the bot and change it, as every share could before roles. `member`: use it only.
 *  `none`: nothing. */
export type BotShareAccess = 'full' | 'member' | 'none'

export function botShareAccessOf(origin: BotShareOrigin | undefined): BotShareAccess {
  if (origin?.paused && !origin.byHandBefore) {
    return 'none'
  }
  return origin?.role === 'member' ? 'member' : 'full'
}

/** The viewer's part of a shared bot (`Bot.shareViewer`); an older host sends neither, and gives full access. */
export const BotShareViewerRoleFields = {
  /** Absent for a bot shared by hand. Only `member` limits what the app offers. */
  role: lazyZodSchema(() => z.enum(TEAM_ROLES).optional().catch(undefined)),
  /** Who can change the bot, by name; sent to a Member. */
  admins: lazyZodSchema(() => z.array(z.string()).optional().catch(undefined))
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
const BotTeamPausedSchema = lazyZodSchema(() => z.object({ reason: z.literal(BOT_TEAM_PAUSED) }))
export function isBotTeamPausedRefusal(data: unknown): boolean {
  return BotTeamPausedSchema.safeParse(data).success
}
