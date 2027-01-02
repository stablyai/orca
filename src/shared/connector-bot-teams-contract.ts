// Mirror of cloud/packages/connector-contract/src/teams-messages.ts for the desktop side.
import * as z from 'zod'
import { BOT_SLACK_DESKTOP_ERRORS } from './connector-bot-slack-contract'
import { CONNECT_ACCOUNT_CHANGED } from './connectors/connector-cloud-contract'
import { lazyZodSchema } from './schema/lazy-zod-schema'
import { salvagingArray } from './validation/zod-salvage'

/** A Microsoft company's id, or a person's in it. */
export const TEAMS_ID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
export const TEAMS_ID_PATTERN = new RegExp(`^${TEAMS_ID}$`)

/** The desktop's own code for a cloud that doesn't list Teams for this account, or has no Teams routes. */
export const BOT_TEAMS_OFF = 'teams_off'

/** The desktop's own code for a teammate's setup on a cloud that takes only the owner's. */
export const BOT_TEAMS_OWNER_SETS_UP = 'owner_sets_up'

/** And for one while somebody else's sign-in, for any service, runs on the owner's computer: the cloud
 *  keeps one per account, so a second would end the first. */
export const BOT_TEAMS_SIGN_IN_BUSY = 'sign_in_busy'

/** The codes a Teams call can be refused with: the cloud's, and the desktop's own. */
export const BOT_TEAMS_ERRORS = [
  BOT_TEAMS_OFF,
  BOT_TEAMS_OWNER_SETS_UP,
  BOT_TEAMS_SIGN_IN_BUSY,
  ...Object.values(BOT_SLACK_DESKTOP_ERRORS),
  CONNECT_ACCOUNT_CHANGED,
  'invalid_request',
  'not_connected',
  'not_ready',
  'rate_limited',
  'teams_not_allowed',
  'unanswered',
  'unknown_bot'
] as const

/** An account's answer that it has Teams. `ownerSetsUp`: a teammate who asks can't set a shared bot up. */
export type TeamsOffered = { ownerSetsUp?: true }

/** What each state means is in the cloud contract. */
export const BOT_TEAMS_STATES = [
  'consent',
  'allowed',
  'making',
  'review',
  'upload',
  'published',
  'installed',
  'declined',
  'blocked',
  'broken',
  'failed',
  'unknown'
] as const

export const TeamsId = lazyZodSchema(() => z.string().regex(TEAMS_ID_PATTERN))

/** What a company is called here, as a sign-in names it and as it is saved. */
export const TeamsCompanyDomain = lazyZodSchema(() =>
  z
    .string()
    .toLowerCase()
    .regex(
      /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/
    )
)

const UnreadableTeam = lazyZodSchema(() =>
  z.object({ id: z.string().min(1), name: z.string().trim().min(1).optional().catch(undefined) })
)

export const ConnectorBotTeamsCompany = lazyZodSchema(() =>
  z.object({
    companyId: TeamsId,
    state: z.enum(BOT_TEAMS_STATES).catch('unknown'),
    actionUrl: z.string().url().optional().catch(undefined),
    since: z.number().int().nonnegative(),
    // Never costs the company: a team this build can't read is skipped alone.
    unreadableTeams: salvagingArray(UnreadableTeam)
      .transform((teams) => [...new Map(teams.map((team) => [team.id, team])).values()])
      .optional()
      .catch(undefined),
    /** The bot's owner hasn't signed in to Microsoft there: until then it answers nobody. */
    needsOwner: z.literal(true).optional().catch(undefined)
  })
)
export type ConnectorBotTeamsCompany = z.infer<typeof ConnectorBotTeamsCompany>

// One company this build can't read is skipped alone.
export const ConnectorBotTeamsResponse = lazyZodSchema(() =>
  z.object({ companies: salvagingArray(ConnectorBotTeamsCompany) })
)

export const ConnectorBotTeamsSetupResponse = lazyZodSchema(() =>
  z.object({
    authorizeUrl: z.string().url(),
    expiresAt: z.number().int().nonnegative(),
    allowUrl: z.string().url().optional().catch(undefined)
  })
)
export type ConnectorBotTeamsSetupResponse = z.infer<typeof ConnectorBotTeamsSetupResponse>

// The cloud's holds a page of text and two pictures, the bigger of at most 64 KB: under 100,000 letters.
const MAX_TEAMS_FILE_CHARS = 256 * 1024
export const ConnectorBotTeamsFileResponse = lazyZodSchema(() =>
  z.object({ zip: z.string().max(MAX_TEAMS_FILE_CHARS).base64().min(1) })
)

export type ConnectorBotTeamsFileResponse = z.infer<typeof ConnectorBotTeamsFileResponse>

/** `current`: whether Teams shows the bot's name of today; null while nobody can say. `filesNeedUpdate`: files
 *  in direct messages wait for the company's admin to upload the app again. */
export const ConnectorBotTeamsNameResponse = lazyZodSchema(() =>
  z.object({
    current: z.boolean().nullable(),
    filesNeedUpdate: z.literal(true).optional().catch(undefined)
  })
)
export type ConnectorBotTeamsNameResponse = z.infer<typeof ConnectorBotTeamsNameResponse>

// One person this build can't read is skipped alone, and then the list says that it isn't complete.
export const ConnectorBotTeamsPeopleResponse = lazyZodSchema(() => {
  const Person = z.object({ id: TeamsId, name: z.string(), detail: z.string() })
  return z
    .object({ people: z.array(z.unknown()), complete: z.boolean() })
    .transform(({ people: listed, complete }) => {
      const people = listed.flatMap((one) => Person.safeParse(one).data ?? [])
      return { people, complete: complete && people.length === listed.length }
    })
})
export type ConnectorBotTeamsPeopleResponse = z.infer<typeof ConnectorBotTeamsPeopleResponse>

// Any success means it was removed: a 204, or an answer this build can't read, only names no page.
export const ConnectorBotTeamsRemoveResponse = lazyZodSchema(() =>
  z.object({ adminUrl: z.string().url().optional().catch(undefined) }).catch({})
)
export type ConnectorBotTeamsRemoveResponse = z.infer<typeof ConnectorBotTeamsRemoveResponse>
