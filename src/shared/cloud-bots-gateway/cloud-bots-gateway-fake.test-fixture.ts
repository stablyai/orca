// A fake Sandbox Control gateway for CLI and mobile tests: answers /v1/team/cloud-bots/* from the C1
// example fixtures, records every request, and plays the gateway's and the connector's refusals
// (a denied caller's 404, a missing key scope, desktop-only mutations).
// A publish approval's decision is forwarded, as Sandbox Control does once it allows it (the
// connector binds it to the head and diff and checks live `approve`).
import { CLOUD_BOTS_RUN_WIRE_FIXTURES } from '../cloud-bots/cloud-bots-run-wire-fixtures'
import { CLOUD_BOTS_WIRE_FIXTURES } from '../cloud-bots/cloud-bots-wire-fixtures'
import { BOT, CONV, RUN } from '../cloud-bots/cloud-bots-wire-fixture-samples'
import * as z from 'zod'
import { RunBoard } from '../cloud-bots/cloud-bots-board-wire'
import {
  ConversationEventsResponse,
  NeedsYouResponse
} from '../cloud-bots/cloud-bots-conversation-wire'
import { RunDetail } from '../cloud-bots/cloud-bots-run-wire'
import { ReviewDiffResponse } from '../cloud-bots/cloud-bots-inspect-wire'
import { GetBotResponse } from '../cloud-bots/cloud-bots-wire'

/** The C1 example payloads, parsed so tests can spread and change them without casts. */
export const gatewayFixtures = {
  runDetail: () => RunDetail.parse(CLOUD_BOTS_RUN_WIRE_FIXTURES.RunDetail[0]),
  runBoard: () => RunBoard.parse(CLOUD_BOTS_RUN_WIRE_FIXTURES.RunBoard[0]),
  getBot: () => GetBotResponse.parse(CLOUD_BOTS_WIRE_FIXTURES.GetBotResponse[0]),
  needsYou: () => NeedsYouResponse.parse(CLOUD_BOTS_WIRE_FIXTURES.NeedsYouResponse[0]),
  reviewDiff: () => ReviewDiffResponse.parse(CLOUD_BOTS_RUN_WIRE_FIXTURES.ReviewDiffResponse[0])
}

/** The requestId a recorded mutation sent, or undefined. */
export function requestIdOf(body: unknown): string | undefined {
  const parsed = z.looseObject({ requestId: z.string() }).safeParse(body)
  return parsed.success ? parsed.data.requestId : undefined
}

export type FakeGatewayCall = {
  method: string
  path: string
  authorization: string | null
  org: string | null
  body: unknown
}

export type FakeGatewayOptions = {
  /** Every bot and run read answers 404, as the connector does for a caller with no grant. */
  denied?: boolean
  /** The caller's API key scopes; absent means a phone or session (no scope check). */
  scopes?: readonly string[]
  /** Answers that replace the fixture for one `METHOD /path` (path without the query). */
  answers?: Record<string, { status?: number; body: unknown }>
  /** Every request fails as if the network were down. */
  offline?: boolean
}

const first = (fixtures: Readonly<Record<string, readonly unknown[]>>, name: string): unknown =>
  fixtures[name]?.[0]

function fixtureFor(method: string, path: string): unknown {
  const c1 = (name: string) => first(CLOUD_BOTS_WIRE_FIXTURES, name)
  const run = (name: string) => first(CLOUD_BOTS_RUN_WIRE_FIXTURES, name)
  const routes: [string, RegExp, () => unknown][] = [
    ['GET', /^\/v1\/team\/cloud-bots$/, () => c1('ListBotsResponse')],
    ['GET', /^\/v1\/team\/cloud-bots\/needs-you$/, () => c1('NeedsYouResponse')],
    // A run link resolves to the fixture run; tests refuse one with an answer override.
    [
      'GET',
      /^\/v1\/team\/cloud-bots\/links\/[A-Za-z0-9_-]{22}$/,
      () => ({ runId: RUN, botId: BOT, conversationId: CONV })
    ],
    // The control plane's /v1/me for these credentials (not a gateway route).
    [
      'GET',
      /^\/v1\/me$/,
      () => ({
        accountId: 'org:acme',
        userId: 'user_requester',
        orgId: 'acme',
        role: 'member',
        via: 'user',
        scopes: ['bots:read', 'bots:write']
      })
    ],
    ['GET', /^\/v1\/team\/cloud-bots\/runs$/, () => run('ListRunsResponse')],
    ['GET', /^\/v1\/team\/cloud-bots\/runs\/cbr_[0-9a-f]{24}$/, () => run('RunDetail')],
    ['GET', /^\/v1\/team\/cloud-bots\/runs\/cbr_[0-9a-f]{24}\/board$/, () => run('RunBoard')],
    [
      'POST',
      /^\/v1\/team\/cloud-bots\/runs\/cbr_[0-9a-f]{24}\/stop$/,
      () => run('StopRunResponse')
    ],
    [
      'POST',
      /^\/v1\/team\/cloud-bots\/runs\/cbr_[0-9a-f]{24}\/tasks\/[a-z0-9-]+\/merge\/cancel$/,
      () => run('CancelMergeResponse')
    ],
    [
      'GET',
      /^\/v1\/team\/cloud-bots\/runs\/cbr_[0-9a-f]{24}\/tasks\/[a-z0-9-]+\/review-diff$/,
      () => run('ReviewDiffResponse')
    ],
    [
      'POST',
      /^\/v1\/team\/cloud-bots\/approvals\/cbp_[0-9a-f]{24}\/decision$/,
      () => c1('DecideApprovalResponse')
    ],
    [
      'GET',
      /^\/v1\/team\/cloud-bots\/conversations\/cbc_[0-9a-f]{24}\/events$/,
      () => c1('ConversationEventsResponse')
    ],
    [
      'POST',
      /^\/v1\/team\/cloud-bots\/conversations\/cbc_[0-9a-f]{24}\/messages$/,
      () => c1('PostMessageResponse')
    ],
    [
      'POST',
      /^\/v1\/team\/cloud-bots\/approvals\/cbp_[0-9a-f]{24}\/answer$/,
      () => c1('AnswerQuestionResponse')
    ],
    ['GET', /^\/v1\/team\/cloud-bots\/cb_[0-9a-f]{24}$/, () => c1('GetBotResponse')],
    [
      'POST',
      /^\/v1\/team\/cloud-bots\/cb_[0-9a-f]{24}\/conversations$/,
      () => c1('StartConversationResponse')
    ]
  ]
  return routes.find(([m, pattern]) => m === method && pattern.test(path))?.[2]()
}

/** A transcript page after `after`, as the connector pages it: `next` is the last seq returned. */
function eventsAfter(fixture: unknown, after: string | null): unknown {
  const page = ConversationEventsResponse.parse(fixture)
  const from = Number(after ?? 0)
  const events = page.events.filter((event) => event.seq > from)
  return { ...page, events, next: events.at(-1)?.seq ?? from }
}

const error = (
  status: number,
  code: string,
  message: string,
  extra: Record<string, unknown> = {}
) =>
  new Response(JSON.stringify({ error: { code, message, ...extra } }), {
    status,
    headers: { 'content-type': 'application/json' }
  })

export function createFakeCloudBotsGateway(options: FakeGatewayOptions = {}) {
  const calls: FakeGatewayCall[] = []
  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    const headers = new Headers(init?.headers)
    const method = init?.method ?? 'GET'
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({
      method,
      path: `${url.pathname}${url.search}`,
      authorization: headers.get('authorization'),
      org: headers.get('x-orca-org'),
      body
    })
    if (options.offline) {
      throw new TypeError('fetch failed')
    }
    const override = options.answers?.[`${method} ${url.pathname}`]
    if (override) {
      return new Response(JSON.stringify(override.body), {
        status: override.status ?? 200,
        headers: { 'content-type': 'application/json', 'x-orca-cloud-bots-features': 'board' }
      })
    }
    if (options.scopes) {
      const scope = method === 'GET' ? 'bots:read' : 'bots:write'
      if (!options.scopes.includes(scope)) {
        return error(403, 'forbidden', `This Orca API key needs the ${scope} scope.`, { scope })
      }
    }
    if (options.denied && url.pathname !== '/v1/team/cloud-bots') {
      return error(404, 'not_found', 'Not found.')
    }
    const fixture = fixtureFor(method, url.pathname)
    const answer = url.pathname.endsWith('/events')
      ? eventsAfter(fixture, url.searchParams.get('after'))
      : fixture
    if (answer === undefined) {
      return method === 'GET'
        ? error(404, 'not_found', 'Not found.')
        : error(403, 'forbidden', 'Do this in the Orca desktop app.', { desktopOnly: true })
    }
    if (options.denied) {
      return new Response(JSON.stringify({ bots: [] }), { status: 200 })
    }
    return new Response(JSON.stringify(answer), {
      status: method === 'POST' && /conversations|messages/.test(url.pathname) ? 202 : 200,
      headers: { 'content-type': 'application/json', 'x-orca-cloud-bots-features': 'board' }
    })
  }
  return { fetch: fetchImpl, calls, ids: { bot: BOT, run: RUN, conversation: CONV } }
}
