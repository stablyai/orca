// What a person a bot is shared with may do with it. A bot shared by hand gives everything its share
// gives today; one shared with the whole team gives what the person's role in the team console says.
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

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

/** `full`: use the bot and change it, as every share could before roles. `member`: use it only.
 *  `paused`: nothing until the team's list can be read again. `none`: nothing. */
export type BotShareAccess = 'full' | 'member' | 'paused' | 'none'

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
/** Why, once the team has said its owner isn't on it: by name, for the words an app says. */
export const BotOwnerLeft = lazyZodSchema(() =>
  z.object({ owner: z.string().min(1), team: z.string().min(1), bot: z.string().min(1) })
)
export type BotOwnerLeft = z.infer<typeof BotOwnerLeft>
// A connection that could not even ask for these would read as an unpaired or too old host. An upload
// the pause cut off is given up, so it holds no place until it runs out.
const CONNECTION_METHODS: ReadonlySet<string> = new Set([
  'status.get',
  'runtime.clientCapabilities.update',
  'pairing.getEndpoints',
  'pairing.provisionRelay',
  'pairing.renewPhonePass',
  'agentSessionAttachment.uploadAbort'
])

/** Answered during a pause too, so an answer to it says nothing about one. */
export const isAnsweredWhilePaused = (method: string): boolean => CONNECTION_METHODS.has(method)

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
