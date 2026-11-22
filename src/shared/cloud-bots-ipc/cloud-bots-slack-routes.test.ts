import { describe, expect, it } from 'vitest'
import { InvalidParams } from './cloud-bots-route-paths'
import { SLACK_ROUTES } from './cloud-bots-slack-routes'

const BOT = 'cb_0123456789abcdef01234567'
const ROUTE = 'cbo_0123456789abcdef01234567'

describe('Cloud Slack routes', () => {
  it('builds each path under the bot, or the caller for the grant', () => {
    expect(SLACK_ROUTES.createSlackGrant.path({ body: {} as never })).toBe(
      '/v1/cloud-bots/slack/grants'
    )
    expect(SLACK_ROUTES.listSlackApps.path({ botId: BOT })).toBe(`/v1/cloud-bots/${BOT}/slack/apps`)
    expect(SLACK_ROUTES.putRoute.path({ botId: BOT, routeId: ROUTE, body: {} as never })).toBe(
      `/v1/cloud-bots/${BOT}/routes/${ROUTE}`
    )
    expect(
      SLACK_ROUTES.listSlackChannels.path({
        botId: BOT,
        teamId: 'T0123',
        cursor: 'dXNlcjpV',
        limit: 50
      })
    ).toBe(`/v1/cloud-bots/${BOT}/slack/channels?teamId=T0123&cursor=dXNlcjpV&limit=50`)
  })

  it('refuses a malformed team or route id before any request', () => {
    expect(() => SLACK_ROUTES.listSlackChannels.path({ botId: BOT, teamId: 't/../x' })).toThrow(
      InvalidParams
    )
    expect(() =>
      SLACK_ROUTES.listSlackChannels.path({ botId: BOT, teamId: 'T1', limit: 500 })
    ).toThrow(InvalidParams)
    expect(() =>
      SLACK_ROUTES.putRoute.path({ botId: BOT, routeId: 'cbo_nope', body: {} as never })
    ).toThrow(InvalidParams)
  })

  it('only sends a Slack configuration refresh token as a grant', () => {
    const body = SLACK_ROUTES.createSlackGrant.body!
    expect(
      body.safeParse({ v: 1, requestId: 'req_grant_1', refreshToken: 'xoxe-1-abc' }).success
    ).toBe(true)
    expect(
      body.safeParse({ v: 1, requestId: 'req_grant_1', refreshToken: 'xoxe.xoxp-1' }).success
    ).toBe(false)
  })
})
