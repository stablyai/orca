// Every C1 op as one connector route (DESIGN 5.1): method, path, the strict wire request its body
// must satisfy and the wire answer it is read with. Path ids are checked before any request.
// Pure (zod and the wire): the desktop's bots-token client and the CLI and mobile gateway clients share it.
import { z } from 'zod'
import {
  CreateBotRequest,
  CreateBotResponse,
  DeleteBotResponse,
  GetBotResponse,
  GetSetupChecksResponse,
  ListBotsResponse,
  MutationOnlyRequest,
  PatchBotRequest,
  PatchBotResponse,
  PutGrantsRequest,
  PutGrantsResponse,
  GetOrgSettingsResponse,
  PutOrgSettingsRequest,
  PutOrgSettingsResponse,
  StartSetupChecksRequest,
  StartSetupChecksResponse
} from '../cloud-bots/cloud-bots-wire'
import {
  DesignateAgentLoginRequest,
  DesignateAgentLoginResponse,
  PutAgentLoginRequest,
  PutAgentLoginResponse,
  WithdrawAgentLoginResponse
} from '../cloud-bots/cloud-bots-agent-login-wire'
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
  RunDetail,
  StopRunRequest,
  StopRunResponse
} from '../cloud-bots/cloud-bots-run-wire'
import {
  ApprovalId,
  BotId,
  ConversationId,
  WorkspaceId
} from '../cloud-bots/cloud-bots-wire-primitives'
import {
  ListRepoOptionsResponse,
  RUN_BOARD_MAX_WAIT_MS,
  RunBoard
} from '../cloud-bots/cloud-bots-board-wire'
import type { CloudBotsOp } from './cloud-bots-ipc-contract'
import {
  DismissHandbackSavedRequest,
  DismissHandbackSavedResponse
} from '../cloud-bots/cloud-bots-handback-wire'
import {
  BASE,
  CheckId,
  InvalidParams,
  LONG_POLL_SLACK_MS,
  bot,
  query,
  run,
  seg,
  type Route
} from './cloud-bots-route-paths'
import { TASK_ROUTES } from './cloud-bots-task-routes'
import { SLACK_ROUTES } from './cloud-bots-slack-routes'
import { SCHEDULE_ROUTES } from './cloud-bots-schedule-routes'

export const ROUTES: { [K in CloudBotsOp]: Route<K> } = {
  ...TASK_ROUTES,
  ...SLACK_ROUTES,
  ...SCHEDULE_ROUTES,
  listBots: { method: 'GET', path: () => BASE, response: ListBotsResponse },
  createBot: {
    method: 'POST',
    path: () => BASE,
    body: CreateBotRequest,
    response: CreateBotResponse
  },
  getBot: { method: 'GET', path: bot, response: GetBotResponse },
  patchBot: { method: 'PATCH', path: bot, body: PatchBotRequest, response: PatchBotResponse },
  putGrants: {
    method: 'PUT',
    path: (p) => `${bot(p)}/grants`,
    body: PutGrantsRequest,
    response: PutGrantsResponse
  },
  deleteBot: {
    method: 'DELETE',
    path: bot,
    body: MutationOnlyRequest,
    response: DeleteBotResponse
  },
  listRepoOptions: {
    method: 'GET',
    path: () => `${BASE}/repo-options`,
    response: ListRepoOptionsResponse
  },
  putAgentLogin: {
    method: 'PUT',
    path: (p) => `${bot(p)}/agent-login`,
    body: PutAgentLoginRequest,
    response: PutAgentLoginResponse
  },
  designateAgentLogin: {
    method: 'POST',
    path: (p) => `${bot(p)}/agent-login/designate`,
    body: DesignateAgentLoginRequest,
    response: DesignateAgentLoginResponse
  },
  withdrawAgentLogin: {
    method: 'DELETE',
    path: (p) => `${bot(p)}/agent-login`,
    body: MutationOnlyRequest,
    response: WithdrawAgentLoginResponse
  },
  startSetupChecks: {
    method: 'POST',
    path: (p) => `${bot(p)}/setup-checks`,
    body: StartSetupChecksRequest,
    response: StartSetupChecksResponse
  },
  getSetupChecks: {
    method: 'GET',
    path: (p) => `${bot(p)}/setup-checks/${seg(CheckId, p.checkId)}`,
    response: GetSetupChecksResponse
  },
  startConversation: {
    method: 'POST',
    path: (p) => `${bot(p)}/conversations`,
    body: StartConversationRequest,
    response: StartConversationResponse
  },
  postMessage: {
    method: 'POST',
    path: (p) => `${BASE}/conversations/${seg(ConversationId, p.conversationId)}/messages`,
    body: PostMessageRequest,
    response: PostMessageResponse
  },
  conversationEvents: {
    method: 'GET',
    path: (p) => {
      const after = z.number().int().nonnegative().optional().safeParse(p.after)
      const waitMs = z
        .number()
        .int()
        .min(0)
        .max(CONVERSATION_EVENTS_MAX_WAIT_MS)
        .optional()
        .safeParse(p.waitMs)
      if (!after.success || !waitMs.success) {
        throw new InvalidParams()
      }
      return `${BASE}/conversations/${seg(ConversationId, p.conversationId)}/events${query({
        after: after.data,
        waitMs: waitMs.data
      })}`
    },
    response: ConversationEventsResponse,
    timeoutMs: (p) => (p.waitMs ?? 0) + LONG_POLL_SLACK_MS
  },
  listRuns: {
    method: 'GET',
    path: (p) => {
      const parsed = z
        .object({
          botId: BotId.optional(),
          needsMe: z.boolean().optional(),
          before: z.number().int().nonnegative().optional(),
          limit: z.number().int().min(1).max(100).optional()
        })
        .safeParse(p)
      if (!parsed.success) {
        throw new InvalidParams()
      }
      const { botId, needsMe, before, limit } = parsed.data
      return `${BASE}/runs${query({ botId, needsMe: needsMe ? 1 : undefined, before, limit })}`
    },
    response: ListRunsResponse
  },
  getRun: { method: 'GET', path: run, response: RunDetail },
  runBoard: {
    method: 'GET',
    path: (p) => {
      const after = z.number().int().nonnegative().optional().safeParse(p.after)
      const waitMs = z
        .number()
        .int()
        .min(0)
        .max(RUN_BOARD_MAX_WAIT_MS)
        .optional()
        .safeParse(p.waitMs)
      if (!after.success || !waitMs.success) {
        throw new InvalidParams()
      }
      return `${run(p)}/board${query({ after: after.data, waitMs: waitMs.data })}`
    },
    response: RunBoard,
    timeoutMs: (p) => (p.waitMs ?? 0) + LONG_POLL_SLACK_MS
  },
  stopRun: {
    method: 'POST',
    path: (p) => `${run(p)}/stop`,
    body: StopRunRequest,
    response: StopRunResponse
  },
  needsYou: { method: 'GET', path: () => `${BASE}/needs-you`, response: NeedsYouResponse },
  dismissHandbackSaved: {
    method: 'POST',
    path: (p) => `${BASE}/workspaces/${seg(WorkspaceId, p.workspaceId)}/handback-saved/dismiss`,
    body: DismissHandbackSavedRequest,
    response: DismissHandbackSavedResponse
  },
  resolveRunLink: {
    method: 'GET',
    path: (p) => `${BASE}/links/${seg(RunLinkToken, p.token)}`,
    response: RunLinkResponse
  },
  getOrgSettings: {
    method: 'GET',
    path: () => `${BASE}/org-settings`,
    response: GetOrgSettingsResponse
  },
  putOrgSettings: {
    method: 'PUT',
    path: () => `${BASE}/org-settings`,
    body: PutOrgSettingsRequest,
    response: PutOrgSettingsResponse
  },
  decideApproval: {
    method: 'POST',
    path: (p) => `${BASE}/approvals/${seg(ApprovalId, p.approvalId)}/decision`,
    body: DecideApprovalRequest,
    response: DecideApprovalResponse
  },
  answerQuestion: {
    method: 'POST',
    path: (p) => `${BASE}/approvals/${seg(ApprovalId, p.approvalId)}/answer`,
    body: AnswerQuestionRequest,
    response: AnswerQuestionResponse
  }
}

export function isCloudBotsOp(op: unknown): op is CloudBotsOp {
  return typeof op === 'string' && Object.hasOwn(ROUTES, op)
}
