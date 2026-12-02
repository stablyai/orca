// The Cloud Slack setup routes of the C1 table (cloud-bots-routes.ts): the caller's Slack grant, the
// bot's app per workspace, the channels it is in, and the bot's routes.
import { z } from 'zod'
import {
  CreateSlackAppRequest,
  CreateSlackAppResponse,
  PutRouteRequest,
  PutRouteResponse
} from '../cloud-bots/cloud-bots-wire'
import {
  CreateSlackGrantRequest,
  CreateSlackGrantResponse,
  ListSlackAppsResponse,
  ListSlackChannelsQuery,
  ListSlackChannelsResponse
} from '../cloud-bots/cloud-bots-slack-wire'
import { RouteId } from '../cloud-bots/cloud-bots-wire-primitives'
import { BASE, InvalidParams, bot, query, seg, type Route } from './cloud-bots-route-paths'

type SlackOp =
  | 'createSlackGrant'
  | 'listSlackApps'
  | 'createSlackApp'
  | 'listSlackChannels'
  | 'putRoute'

export const SLACK_ROUTES: { [K in SlackOp]: Route<K> } = {
  createSlackGrant: {
    method: 'POST',
    path: () => `${BASE}/slack/grants`,
    body: CreateSlackGrantRequest,
    response: CreateSlackGrantResponse
  },
  listSlackApps: {
    method: 'GET',
    path: (p) => `${bot(p)}/slack/apps`,
    response: ListSlackAppsResponse
  },
  createSlackApp: {
    method: 'POST',
    path: (p) => `${bot(p)}/slack/apps`,
    body: CreateSlackAppRequest,
    response: CreateSlackAppResponse
  },
  listSlackChannels: {
    method: 'GET',
    path: (p) => {
      const parsed = ListSlackChannelsQuery.safeParse({
        teamId: p.teamId,
        cursor: p.cursor,
        limit: p.limit
      })
      if (
        !parsed.success ||
        !z
          .string()
          .regex(/^[A-Z0-9]+$/)
          .safeParse(p.teamId).success
      ) {
        throw new InvalidParams()
      }
      return `${bot(p)}/slack/channels${query(parsed.data)}`
    },
    response: ListSlackChannelsResponse
  },
  putRoute: {
    method: 'PUT',
    path: (p) => `${bot(p)}/routes/${seg(RouteId, p.routeId)}`,
    body: PutRouteRequest,
    response: PutRouteResponse
  }
}
