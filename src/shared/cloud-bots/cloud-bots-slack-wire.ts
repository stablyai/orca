// C1: Cloud Slack setup (post-M1; DESIGN "Cloud Slack setup routes"; WS-2 implements, WS-8
// consumes). Creating a bot's app is CreateSlackApp in cloud-bots-wire.ts, and routes are
// PutRoute there. Rules: see cloud-bots-wire.ts.
import * as z from 'zod'
import { EpochMs, RequestId, WireVersion } from './cloud-bots-wire-primitives'

const SlackTeamId = z.string().min(1).max(32)

// GET /v1/cloud-bots/:botId/slack/channels?teamId&cursor&limit: the channels the bot's app is in,
// for the route editor. Needs `configure` on the bot. `cursor` is opaque: pass the last
// `nextCursor` back unchanged.
export const ListSlackChannelsQuery = z.strictObject({
  teamId: SlackTeamId,
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional()
})
export const SlackChannelView = z.looseObject({
  id: z.string().min(1),
  name: z.string(),
  isPrivate: z.boolean(),
  /** Slack Connect or externally shared: server-written text then names people "a teammate". */
  isShared: z.boolean()
})
export const ListSlackChannelsResponse = z.looseObject({
  channels: z.array(SlackChannelView),
  /** null on the last page. */
  nextCursor: z.string().nullable()
})

// GET /v1/cloud-bots/:botId/slack/apps: the bot's app per Slack team.
export const SlackAppView = z.looseObject({
  teamId: SlackTeamId,
  /** null until Slack has created the app. */
  appId: z.string().nullable(),
  installed: z.boolean(),
  /** When a pending install link stops working; null when there's no pending install. */
  expiresAt: EpochMs.nullable()
})
export const ListSlackAppsResponse = z.looseObject({ apps: z.array(SlackAppView) })

// POST /v1/cloud-bots/slack/grants: the caller's own Slack grant for a team, under the bots
// token and keyed by the caller, so cloud bots never depend on a host's connector token.
export const CreateSlackGrantRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  teamId: SlackTeamId
})
export const CreateSlackGrantResponse = z.looseObject({ installUrl: z.url() })
