// The C1 routes the gateway forwards, one per op: method, path (ids checked against the wire before
// they become part of a URL), body and the answer's schema. The client in
// cloud-bots-gateway-client.ts sends them; nothing here touches the network.
import * as z from 'zod'
import { GetBotResponse, ListBotsResponse } from '../cloud-bots/cloud-bots-wire'
import {
  AnswerQuestionRequest,
  AnswerQuestionResponse,
  CONVERSATION_EVENTS_MAX_WAIT_MS,
  ConversationEventsResponse,
  DecideApprovalRequest,
  DecideApprovalResponse,
  NeedsYouResponse,
  PostMessageRequest,
  PostMessageResponse,
  RunLinkResponse,
  RunLinkToken,
  StartConversationRequest,
  StartConversationResponse
} from '../cloud-bots/cloud-bots-conversation-wire'
import {
  ListRunsResponse,
  RUN_PHASES,
  RunDetail,
  StopRunRequest,
  StopRunResponse
} from '../cloud-bots/cloud-bots-run-wire'
import { RUN_BOARD_MAX_WAIT_MS, RunBoard } from '../cloud-bots/cloud-bots-board-wire'
import { CancelMergeRequest, CancelMergeResponse } from '../cloud-bots/cloud-bots-merge-wire'
import { ReviewDiffResponse } from '../cloud-bots/cloud-bots-inspect-wire'
import {
  ApprovalId,
  BotId,
  ConversationId,
  RunId,
  TaskKey,
  WIRE_VERSION
} from '../cloud-bots/cloud-bots-wire-primitives'

export const CLOUD_BOTS_GATEWAY_BASE = '/v1/team/cloud-bots'

/** Past the server's long-poll wait, so the poll ends on the server's answer, not ours. */
const LONG_POLL_SLACK_MS = 10_000

type Method = 'GET' | 'POST'

export type GatewayRoute<P, T> = {
  method: Method
  path: (params: P) => string
  body?: (params: P, requestId: string) => unknown
  response: z.ZodType<T>
  timeoutMs?: (params: P) => number
}

export class InvalidParams extends Error {}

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

/**
 * A mutation body read through its strict C1 request schema, so a body that drifts from the wire
 * (a renamed or extra field) fails here and in tests, never on the server. A requestId the wire
 * refuses is a bad parameter.
 */
function wire<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    throw new InvalidParams()
  }
  return parsed.data
}

export const ROUTES = {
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
    path: (p: {
      botId?: string
      phase?: string
      needsMe?: boolean
      before?: number
      limit?: number
    }) => {
      if (p.botId !== undefined) {
        seg(BotId, p.botId)
      }
      if (p.phase !== undefined && !RunPhase.safeParse(p.phase).success) {
        throw new InvalidParams()
      }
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
  resolveRunLink: route({
    method: 'GET',
    path: (p: { token: string }) =>
      `${CLOUD_BOTS_GATEWAY_BASE}/links/${seg(RunLinkToken, p.token)}`,
    response: RunLinkResponse
  }),
  needsYou: route({
    method: 'GET',
    path: (_p: Record<string, never>) => `${CLOUD_BOTS_GATEWAY_BASE}/needs-you`,
    response: NeedsYouResponse
  }),
  conversationEvents: route({
    method: 'GET',
    path: (p: { conversationId: string; after?: number; waitMs?: number }) =>
      `${CLOUD_BOTS_GATEWAY_BASE}/conversations/${seg(ConversationId, p.conversationId)}/events${query(
        {
          after: p.after,
          waitMs: p.waitMs
        }
      )}`,
    response: ConversationEventsResponse,
    timeoutMs: waitMsWithin(CONVERSATION_EVENTS_MAX_WAIT_MS)
  }),
  startConversation: route({
    method: 'POST',
    path: (p: { botId: string; text: string; publish?: 'off' }) => `${bot(p.botId)}/conversations`,
    body: (p, requestId) =>
      wire(StartConversationRequest, {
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
    body: (p, requestId) =>
      wire(PostMessageRequest, { v: WIRE_VERSION, requestId, text: textOf(p.text) }),
    response: PostMessageResponse
  }),
  stopRun: route({
    method: 'POST',
    path: (p: { runId: string }) => `${run(p.runId)}/stop`,
    body: (_p, requestId) => wire(StopRunRequest, { v: WIRE_VERSION, requestId }),
    response: StopRunResponse
  }),
  /** The broker's diff of a task's work, published or not (`inspect`). */
  reviewDiff: route({
    method: 'GET',
    path: (p: { runId: string; taskKey: string }) =>
      `${run(p.runId)}/tasks/${seg(TaskKey, p.taskKey)}/review-diff`,
    response: ReviewDiffResponse
  }),
  /**
   * A publish approval's decision, bound to the head and diff the person was shown: the server
   * refuses it as `approval_stale` if either moved, and checks live `approve` itself.
   */
  decideApproval: route({
    method: 'POST',
    path: (p: {
      approvalId: string
      decision: 'approve' | 'reject' | 'request_changes'
      expectedHeadSha: string
      expectedDiffSha256: string
      note?: string
    }) => `${CLOUD_BOTS_GATEWAY_BASE}/approvals/${seg(ApprovalId, p.approvalId)}/decision`,
    body: (p, requestId) =>
      wire(DecideApprovalRequest, {
        v: WIRE_VERSION,
        requestId,
        decision: p.decision,
        expectedHeadSha: p.expectedHeadSha,
        expectedDiffSha256: p.expectedDiffSha256,
        ...(p.note?.trim() ? { note: p.note.trim() } : {})
      }),
    response: DecideApprovalResponse
  }),
  cancelMerge: route({
    method: 'POST',
    path: (p: { runId: string; taskKey: string }) =>
      `${run(p.runId)}/tasks/${seg(TaskKey, p.taskKey)}/merge/cancel`,
    body: (_p, requestId) => wire(CancelMergeRequest, { v: WIRE_VERSION, requestId }),
    response: CancelMergeResponse
  }),
  answerQuestion: route({
    method: 'POST',
    path: (p: { approvalId: string; answer: string }) =>
      `${CLOUD_BOTS_GATEWAY_BASE}/approvals/${seg(ApprovalId, p.approvalId)}/answer`,
    body: (p, requestId) =>
      wire(AnswerQuestionRequest, { v: WIRE_VERSION, requestId, answer: textOf(p.answer) }),
    response: AnswerQuestionResponse
  })
} as const

type Routes = typeof ROUTES
export type CloudBotsGatewayOp = keyof Routes
export type CloudBotsGatewayParams<K extends CloudBotsGatewayOp> =
  Routes[K] extends GatewayRoute<infer P, unknown> ? P : never
export type CloudBotsGatewayValue<K extends CloudBotsGatewayOp> =
  Routes[K] extends GatewayRoute<never, infer T> ? T : never
