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
  /**
   * Slack's is_ext_shared or is_pending_ext_shared (Slack Connect). Display only: never cache it
   * for naming people, since the server decides naming at send time.
   */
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
  /** The workspace's name as Slack last reported it; null or absent when unknown: show the id. */
  teamName: z.string().max(256).nullable().optional(),
  /** null until Slack has created the app. */
  appId: z.string().nullable(),
  installed: z.boolean(),
  /** When a pending install link stops working; null when there's no pending install. */
  expiresAt: EpochMs.nullable()
})
export const ListSlackAppsResponse = z.looseObject({ apps: z.array(SlackAppView) })

// POST /v1/cloud-bots/slack/grants: the caller pastes an app configuration refresh token that a
// workspace admin generated in Slack ("Your apps", "App configuration tokens"). Slack has no OAuth
// flow that issues one. Same as the host route, but under the bots token and keyed by the caller,
// so cloud bots never depend on a host's connector token. The server spends the token at once
// through Slack's rotate call, stores only the rotated pair, and never logs or echoes it. The team
// comes from Slack's rotate answer, never from the client. Errors: 400 `invalid_request` with
// reason `grant_expired` when Slack refuses the token; 503 `unavailable`, retryable, when Slack
// doesn't answer.
export const CreateSlackGrantRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  refreshToken: z.string().startsWith('xoxe-').max(2048)
})
export const CreateSlackGrantResponse = z.looseObject({ teamId: SlackTeamId })

// DELETE /v1/cloud-bots/slack/grants/:teamId: revokes the caller's grant for that team. 204, no
// body; idempotent.
