// Mirror of cloud/packages/connector-contract/src/teams-messages.ts for the desktop side.
import * as z from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'
import { salvagingArray } from './validation/zod-salvage'

/** A Microsoft company's id, or a person's in it. */
export const TEAMS_ID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

/** The desktop's own code for a cloud that doesn't list Teams for this account, or has no Teams routes. */
export const BOT_TEAMS_OFF = 'teams_off'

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

export const ConnectorBotTeamsCompany = lazyZodSchema(() =>
  z.object({
    companyId: TeamsId,
    state: z.enum(BOT_TEAMS_STATES).catch('unknown'),
    actionUrl: z.string().url().optional().catch(undefined),
    since: z.number().int().nonnegative()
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

export const ConnectorBotTeamsFileResponse = lazyZodSchema(() =>
  z.object({ zip: z.string().base64().min(1) })
)

/** `current`: whether Teams shows the bot's name of today; null while nobody can say. */
export const ConnectorBotTeamsNameResponse = lazyZodSchema(() =>
  z.object({ current: z.boolean().nullable() })
)

// One person this build can't read is skipped alone.
export const ConnectorBotTeamsPeopleResponse = lazyZodSchema(() =>
  z.object({
    people: salvagingArray(z.object({ id: TeamsId, name: z.string(), detail: z.string() })),
    complete: z.boolean()
  })
)
export type ConnectorBotTeamsPeopleResponse = z.infer<typeof ConnectorBotTeamsPeopleResponse>

// Any success means it was removed: a 204, or an answer this build can't read, only names no page.
export const ConnectorBotTeamsRemoveResponse = lazyZodSchema(() =>
  z.object({ adminUrl: z.string().url().optional().catch(undefined) }).catch({})
)
export type ConnectorBotTeamsRemoveResponse = z.infer<typeof ConnectorBotTeamsRemoveResponse>
