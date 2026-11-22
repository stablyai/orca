// Orca Cloud Bots for clients without a bots token (the CLI and mobile). They reach the C1 routes
// through Sandbox Control's gateway, `/v1/team/cloud-bots/*`, which authenticates the caller (an API
// key or a phone's device token) and forwards to the connector's `/v1/cloud-bots/*` (DESIGN 5.2).
//
// Only what the gateway forwards lives here: reads, asking and following up, stop, cancelling a merge,
// answering a question, and workspace access after a takeover. Creating, configuring and enabling a
// bot is desktop-only. Every answer is parsed with the C1 wire; permission, phase and capabilities are
// the server's, never decided here. Imports zod and the C1 wire only, so Node and Hermes both run it.
import * as z from 'zod'
import { CloudBotsErrorBody } from '../cloud-bots/cloud-bots-errors'
import { GetBotResponse, ListBotsResponse } from '../cloud-bots/cloud-bots-wire'
import {
  AnswerQuestionResponse,
  CONVERSATION_EVENTS_MAX_WAIT_MS,
  ConversationEventsResponse,
  NeedsYouResponse,
  PostMessageResponse,
  StartConversationResponse
} from '../cloud-bots/cloud-bots-conversation-wire'
import { ListRunsResponse, RUN_PHASES, RunDetail, StopRunResponse } from '../cloud-bots/cloud-bots-run-wire'
import { RUN_BOARD_MAX_WAIT_MS, RunBoard } from '../cloud-bots/cloud-bots-board-wire'
import { CancelMergeResponse } from '../cloud-bots/cloud-bots-merge-wire'
import { WorkspaceAccessResponse } from '../cloud-bots/cloud-bots-inspect-wire'
import {
  ApprovalId,
  BotId,
  CLOUD_BOTS_FEATURES_HEADER,
  CLOUD_BOTS_ORG_HEADER,
  ConversationId,
  RunId,
  TaskKey,
  WIRE_VERSION,
  WorkspaceId
} from '../cloud-bots/cloud-bots-wire-primitives'

export const CLOUD_BOTS_GATEWAY_BASE = '/v1/team/cloud-bots'

const DEFAULT_TIMEOUT_MS = 20_000
/** Past the server's long-poll wait, so the poll ends on the server's answer, not ours. */
const LONG_POLL_SLACK_MS = 10_000

type Method = 'GET' | 'POST'

type GatewayRoute<P, T> = {
  method: Method
  path: (params: P) => string
  body?: (params: P, requestId: string) => unknown
  response: z.ZodType<T>
  timeoutMs?: (params: P) => number
}

class InvalidParams extends Error {}

/** Infers each route's params from its `path`, so `body` is typed from the same params. */
function route<P, T>(definition: GatewayRoute<P, T>): GatewayRoute<P, T> {
  return definition
}

function seg(schema: z.ZodType<string>, value: unknown): string {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw new InvalidParams()
  }
  return encodeURIComponent(parsed.data)
}

function query(entries: Record<string, string | number | boolean | undefined>): string {
  const parts: string[] = []
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined) {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
    }
  }
  return parts.length > 0 ? `?${parts.join('&')}` : ''
}

const Text = z.string().trim().min(1).max(32_000)
const RunPhase = z.enum(RUN_PHASES)
const waitMsWithin = (max: number) => (p: { waitMs?: number }) =>
  Math.min(Math.max(p.waitMs ?? 0, 0), max) + LONG_POLL_SLACK_MS

const bot = (botId: string) => `${CLOUD_BOTS_GATEWAY_BASE}/${seg(BotId, botId)}`
const run = (runId: string) => `${CLOUD_BOTS_GATEWAY_BASE}/runs/${seg(RunId, runId)}`

function textOf(text: unknown): string {
  const parsed = Text.safeParse(text)
  if (!parsed.success) {
    throw new InvalidParams()
  }
  return parsed.data
}

const ROUTES = {
  listBots: route({
    method: 'GET',
    path: (_p: Record<string, never>) => CLOUD_BOTS_GATEWAY_BASE,
    response: ListBotsResponse
  }),
  getBot: route({
    method: 'GET',
    path: (p: { botId: string }) => bot(p.botId),
    response: GetBotResponse
  }),
  listRuns: route({
    method: 'GET',
    path: (p: { botId?: string; phase?: string; needsMe?: boolean; before?: number; limit?: number }) => {
      if (p.botId !== undefined) seg(BotId, p.botId)
      if (p.phase !== undefined && !RunPhase.safeParse(p.phase).success) throw new InvalidParams()
      return `${CLOUD_BOTS_GATEWAY_BASE}/runs${query({
        botId: p.botId,
        phase: p.phase,
        needsMe: p.needsMe ? '1' : undefined,
        before: p.before,
        limit: p.limit
      })}`
    },
    response: ListRunsResponse
  }),
  getRun: route({
    method: 'GET',
    path: (p: { runId: string }) => run(p.runId),
    response: RunDetail
  }),
  getBoard: route({
    method: 'GET',
    path: (p: { runId: string; after?: number; waitMs?: number }) =>
      `${run(p.runId)}/board${query({ after: p.after, waitMs: p.waitMs })}`,
    response: RunBoard,
    timeoutMs: waitMsWithin(RUN_BOARD_MAX_WAIT_MS)
  }),
  needsYou: route({
    method: 'GET',
    path: (_p: Record<string, never>) => `${CLOUD_BOTS_GATEWAY_BASE}/needs-you`,
    response: NeedsYouResponse
  }),
  conversationEvents: route({
    method: 'GET',
    path: (p: { conversationId: string; after?: number; waitMs?: number }) =>
      `${CLOUD_BOTS_GATEWAY_BASE}/conversations/${seg(ConversationId, p.conversationId)}/events${query({
        after: p.after,
        waitMs: p.waitMs
      })}`,
    response: ConversationEventsResponse,
    timeoutMs: waitMsWithin(CONVERSATION_EVENTS_MAX_WAIT_MS)
  }),
  startConversation: route({
    method: 'POST',
    path: (p: { botId: string; text: string; publish?: 'off' }) => `${bot(p.botId)}/conversations`,
    body: (p, requestId) => ({
      v: WIRE_VERSION,
      requestId,
      text: textOf(p.text),
      ...(p.publish === 'off' ? { publish: 'off' } : {})
    }),
    response: StartConversationResponse
  }),
  postMessage: route({
    method: 'POST',
    path: (p: { conversationId: string; text: string }) =>
      `${CLOUD_BOTS_GATEWAY_BASE}/conversations/${seg(ConversationId, p.conversationId)}/messages`,
    body: (p, requestId) => ({ v: WIRE_VERSION, requestId, text: textOf(p.text) }),
    response: PostMessageResponse
  }),
  stopRun: route({
    method: 'POST',
    path: (p: { runId: string }) => `${run(p.runId)}/stop`,
    body: (_p, requestId) => ({ v: WIRE_VERSION, requestId }),
    response: StopRunResponse
  }),
  cancelMerge: route({
    method: 'POST',
    path: (p: { runId: string; taskKey: string }) =>
      `${run(p.runId)}/tasks/${seg(TaskKey, p.taskKey)}/merge/cancel`,
    body: (_p, requestId) => ({ v: WIRE_VERSION, requestId }),
    response: CancelMergeResponse
  }),
  answerQuestion: route({
    method: 'POST',
    path: (p: { approvalId: string; answer: string }) =>
      `${CLOUD_BOTS_GATEWAY_BASE}/approvals/${seg(ApprovalId, p.approvalId)}/answer`,
    body: (p, requestId) => ({ v: WIRE_VERSION, requestId, answer: textOf(p.answer) }),
    response: AnswerQuestionResponse
  }),
  workspaceAccess: route({
    method: 'POST',
    path: (p: { runId: string; workspaceId: string; action: 'open' | 'grant' | 'wake' | 'lease' }) =>
      `${run(p.runId)}/workspaces/${seg(WorkspaceId, p.workspaceId)}/access`,
    body: (p) => {
      if (!['open', 'grant', 'wake', 'lease'].includes(p.action)) throw new InvalidParams()
      return { v: WIRE_VERSION, action: p.action }
    },
    response: WorkspaceAccessResponse
  })
} as const

type Routes = typeof ROUTES
export type CloudBotsGatewayOp = keyof Routes
export type CloudBotsGatewayParams<K extends CloudBotsGatewayOp> =
  Routes[K] extends GatewayRoute<infer P, unknown> ? P : never
export type CloudBotsGatewayValue<K extends CloudBotsGatewayOp> =
  Routes[K] extends GatewayRoute<never, infer T> ? T : never

/** Where a failure came from: the server's C1 code, or one of the client's own. */
export type CloudBotsGatewayFailure = {
  code: string
  /** The HTTP status, or null when no answer arrived. */
  status: number | null
  message?: string
  retryable?: boolean
  retryAfterMs?: number
  /** The API key scope the gateway asked for (`bots:read` or `bots:write`). */
  scope?: string
  /** The gateway refused: this is done in the Orca desktop app. */
  desktopOnly?: boolean
}

export type CloudBotsGatewayResult<T> =
  | { ok: true; value: T; features: string[] }
  | { ok: false; error: CloudBotsGatewayFailure }

export type CloudBotsGatewayClient = {
  call<K extends CloudBotsGatewayOp>(
    op: K,
    params: CloudBotsGatewayParams<K>,
    options?: { signal?: AbortSignal; requestId?: string }
  ): Promise<CloudBotsGatewayResult<CloudBotsGatewayValue<K>>>
}

// Control and bidi characters become spaces so a server message can't reshape where it is shown.
function cleanMessage(text: string): string | undefined {
  return (
    text
      .replace(/[\p{Cc}\p{Cf}\u2028\u2029\s]+/gu, ' ')
      .trim()
      .slice(0, 500) || undefined
  )
}

const GatewayRefusalExtras = z.looseObject({
  error: z.looseObject({ scope: z.string().optional(), desktopOnly: z.boolean().optional() })
})

function failureFrom(status: number, body: unknown): CloudBotsGatewayFailure {
  const parsed = CloudBotsErrorBody.safeParse(body)
  if (!parsed.success) {
    return { code: status === 404 ? 'not_found' : 'unavailable', status }
  }
  const { code, message, retryable, retryAfterMs } = parsed.data.error
  const extras = GatewayRefusalExtras.safeParse(body)
  const cleaned = cleanMessage(message)
  const scope = extras.success ? extras.data.error.scope : undefined
  return {
    code,
    status,
    ...(cleaned ? { message: cleaned } : {}),
    ...(retryable === undefined ? {} : { retryable }),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    ...(scope && /^bots:(read|write)$/.test(scope) ? { scope } : {}),
    ...(extras.success && extras.data.error.desktopOnly ? { desktopOnly: true } : {})
  }
}

export function createCloudBotsGatewayClient(deps: {
  /** The control plane origin (Sandbox Control), e.g. https://api.orca.dev. No trailing slash needed. */
  baseUrl: string
  /** A bearer for each request: an API key, or a freshly signed device token. */
  token: () => string | Promise<string>
  /** The team the client acts for; the gateway refuses a token from another team. */
  orgId?: string | null
  /** A fresh idempotency key for each mutation (8-64 of [A-Za-z0-9_-]). */
  newRequestId: () => string
  fetch?: typeof globalThis.fetch
}): CloudBotsGatewayClient {
  const fetchImpl = deps.fetch ?? globalThis.fetch
  const origin = deps.baseUrl.replace(/\/+$/, '')
  return {
    async call(op, params, options = {}) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ROUTES is keyed by op; each entry's params and response match its own key
      const definition = ROUTES[op] as unknown as GatewayRoute<typeof params, CloudBotsGatewayValue<typeof op>>
      let path: string
      let body: unknown
      const requestId = options.requestId ?? deps.newRequestId()
      try {
        path = definition.path(params)
        body = definition.body ? definition.body(params, requestId) : undefined
      } catch (error) {
        if (error instanceof InvalidParams) {
          return { ok: false, error: { code: 'invalid_params', status: null } }
        }
        throw error
      }
      // Hermes lacks AbortSignal.timeout/any, so the deadline is a plain controller.
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), definition.timeoutMs?.(params) ?? DEFAULT_TIMEOUT_MS)
      const onAbort = () => controller.abort()
      options.signal?.addEventListener('abort', onAbort)
      let response: Response
      try {
        response = await fetchImpl(`${origin}${path}`, {
          method: definition.method,
          headers: {
            authorization: `Bearer ${await deps.token()}`,
            accept: 'application/json',
            ...(deps.orgId ? { [CLOUD_BOTS_ORG_HEADER]: deps.orgId } : {}),
            ...(body === undefined ? {} : { 'content-type': 'application/json' })
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          // Why: a redirect could carry the bearer to another origin.
          redirect: 'error',
          signal: controller.signal
        })
      } catch {
        return {
          ok: false,
          error: {
            code: options.signal?.aborted ? 'aborted' : controller.signal.aborted ? 'timeout' : 'unreachable',
            status: null,
            // A mutation may have landed: retrying with the same requestId replays its answer.
            ...(definition.method === 'POST' ? { retryable: true } : {})
          }
        }
      } finally {
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
      }
      const raw: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        return { ok: false, error: failureFrom(response.status, raw) }
      }
      const parsed = definition.response.safeParse(raw)
      if (!parsed.success) {
        return { ok: false, error: { code: 'invalid_response', status: response.status } }
      }
      const features = (response.headers.get(CLOUD_BOTS_FEATURES_HEADER) ?? '')
        .split(',')
        .map((feature) => feature.trim())
        .filter(Boolean)
      return { ok: true, value: parsed.data, features }
    }
  }
}
