// Renderer <-> main bridge for Orca Cloud Bots. Each op is one C1 route (DESIGN 5.1): the renderer
// names the op and its params, main mints the bots token, calls the connector and parses the answer
// with the C1 wire. Permission, phase and capabilities stay the server's; nothing here decides them.
import type * as z from 'zod'
import type {
  CreateBotRequest,
  CreateBotResponse,
  CreateSlackAppRequest,
  CreateSlackAppResponse,
  GetBotResponse,
  GetSetupChecksResponse,
  ListBotsResponse,
  MutationOnlyRequest,
  PatchBotRequest,
  PatchBotResponse,
  GetOrgSettingsResponse,
  PutGrantsRequest,
  PutGrantsResponse,
  PutOrgSettingsRequest,
  PutOrgSettingsResponse,
  PutRouteRequest,
  PutRouteResponse,
  StartSetupChecksRequest,
  StartSetupChecksResponse,
  DeleteBotResponse
} from '../cloud-bots/cloud-bots-wire'
import type {
  DesignateAgentLoginRequest,
  DesignateAgentLoginResponse,
  PutAgentLoginRequest,
  PutAgentLoginResponse,
  WithdrawAgentLoginResponse
} from '../cloud-bots/cloud-bots-agent-login-wire'
import type {
  AnswerQuestionRequest,
  AnswerQuestionResponse,
  ConversationEventsResponse,
  DecideApprovalRequest,
  DecideApprovalResponse,
  NeedsYouResponse,
  PostMessageRequest,
  PostMessageResponse,
  RunLinkResponse,
  StartConversationRequest,
  StartConversationResponse
} from '../cloud-bots/cloud-bots-conversation-wire'
import type {
  HandbackRequest,
  HandbackResponse,
  ListRunsResponse,
  PublishTaskRequest,
  PublishTaskResponse,
  RetryTaskRequest,
  RetryTaskResponse,
  RunDetail,
  StopRunRequest,
  StopRunResponse,
  TakeoverRequest,
  TakeoverResponse
} from '../cloud-bots/cloud-bots-run-wire'
import type {
  InspectBlobResponse,
  InspectTreeResponse,
  ReviewDiffResponse,
  WorkspaceAccessRequest,
  WorkspaceAccessResponse
} from '../cloud-bots/cloud-bots-inspect-wire'
import type {
  DismissHandbackSavedRequest,
  DismissHandbackSavedResponse
} from '../cloud-bots/cloud-bots-handback-wire'
import type { CloudBotsErrorCode } from '../cloud-bots/cloud-bots-errors'
import type { ListRepoOptionsResponse, RunBoard } from '../cloud-bots/cloud-bots-board-wire'
import type {
  CancelMergeRequest,
  CancelMergeResponse,
  MergeTaskRequest,
  MergeTaskResponse,
  ReverifyMergeRequest,
  ReverifyMergeResponse
} from '../cloud-bots/cloud-bots-merge-wire'

import type {
  CreateSlackGrantRequest,
  CreateSlackGrantResponse,
  ListSlackAppsResponse,
  ListSlackChannelsResponse
} from '../cloud-bots/cloud-bots-slack-wire'
import type {
  CreateScheduleRequest,
  ListScheduleFiresResponse,
  ListSchedulesResponse,
  PatchScheduleRequest,
  PreviewScheduleRequest,
  PreviewScheduleResponse,
  RunScheduleResponse,
  ScheduleResponse
} from '../cloud-bots/cloud-bots-schedule-wire'

type In<T extends z.ZodType> = z.input<T>
type Out<T extends z.ZodType> = z.output<T>

/** Every op: the params the renderer sends and the parsed answer it gets back. */
export type CloudBotsOps = {
  listBots: { params: Record<string, never>; result: Out<typeof ListBotsResponse> }
  createBot: {
    params: { body: In<typeof CreateBotRequest> }
    result: Out<typeof CreateBotResponse>
  }
  getBot: { params: { botId: string }; result: Out<typeof GetBotResponse> }
  patchBot: {
    params: { botId: string; body: In<typeof PatchBotRequest> }
    result: Out<typeof PatchBotResponse>
  }
  /** Replaces the bot's grants (`configure`), against the etag the caller read. */
  putGrants: {
    params: { botId: string; body: In<typeof PutGrantsRequest> }
    result: Out<typeof PutGrantsResponse>
  }
  deleteBot: {
    params: { botId: string; body: In<typeof MutationOnlyRequest> }
    result: Out<typeof DeleteBotResponse>
  }
  /**
   * Stores the caller's Slack grant from a pasted app configuration refresh token (`xoxe-`). The
   * token is a secret: it is sent once and never kept, logged or echoed on this side either.
   */
  createSlackGrant: {
    params: { body: In<typeof CreateSlackGrantRequest> }
    result: Out<typeof CreateSlackGrantResponse>
  }
  /** The bot's Slack app per workspace (`configure`). */
  listSlackApps: { params: { botId: string }; result: Out<typeof ListSlackAppsResponse> }
  /** Makes or resumes the bot's app in a workspace, with the caller's cloud grant; Slack's install link. */
  createSlackApp: {
    params: { botId: string; body: In<typeof CreateSlackAppRequest> }
    result: Out<typeof CreateSlackAppResponse>
  }
  /** One page of the channels the bot's app is in (`configure`). */
  listSlackChannels: {
    params: { botId: string; teamId: string; cursor?: string; limit?: number }
    result: Out<typeof ListSlackChannelsResponse>
  }
  /** Upserts a route under a client-minted `cbo_` id (`configure`). */
  putRoute: {
    params: { botId: string; routeId: string; body: In<typeof PutRouteRequest> }
    result: Out<typeof PutRouteResponse>
  }
  /** The bot's schedules (`inspect`); create, edit, stop need `configure`, run now `ask`. */
  listSchedules: { params: { botId: string }; result: Out<typeof ListSchedulesResponse> }
  createSchedule: {
    params: { botId: string; body: In<typeof CreateScheduleRequest> }
    result: Out<typeof ScheduleResponse>
  }
  /** Edit, pause or resume, against the etag the caller read. */
  patchSchedule: {
    params: { botId: string; scheduleId: string; body: In<typeof PatchScheduleRequest> }
    result: Out<typeof ScheduleResponse>
  }
  stopSchedule: {
    params: { botId: string; scheduleId: string; body: In<typeof MutationOnlyRequest> }
    result: Out<typeof ScheduleResponse>
  }
  runSchedule: {
    params: { botId: string; scheduleId: string; body: In<typeof MutationOnlyRequest> }
    result: Out<typeof RunScheduleResponse>
  }
  /** Newest first; `before` is the previous page's opaque `nextBefore`. */
  listScheduleFires: {
    params: { botId: string; scheduleId: string; before?: string; limit?: number }
    result: Out<typeof ListScheduleFiresResponse>
  }
  /** Validates a rule and lists its next runs, for the editor (any member). */
  previewSchedule: {
    params: { body: In<typeof PreviewScheduleRequest> }
    result: Out<typeof PreviewScheduleResponse>
  }
  /** The repos, base branches and environments a cloud bot can be set up on. */
  listRepoOptions: { params: Record<string, never>; result: Out<typeof ListRepoOptionsResponse> }
  putAgentLogin: {
    params: { botId: string; body: In<typeof PutAgentLoginRequest> }
    result: Out<typeof PutAgentLoginResponse>
  }
  designateAgentLogin: {
    params: { botId: string; body: In<typeof DesignateAgentLoginRequest> }
    result: Out<typeof DesignateAgentLoginResponse>
  }
  withdrawAgentLogin: {
    params: { botId: string; body: In<typeof MutationOnlyRequest> }
    result: Out<typeof WithdrawAgentLoginResponse>
  }
  startSetupChecks: {
    params: { botId: string; body: In<typeof StartSetupChecksRequest> }
    result: Out<typeof StartSetupChecksResponse>
  }
  getSetupChecks: {
    params: { botId: string; checkId: string }
    result: Out<typeof GetSetupChecksResponse>
  }
  startConversation: {
    params: { botId: string; body: In<typeof StartConversationRequest> }
    result: Out<typeof StartConversationResponse>
  }
  postMessage: {
    params: { conversationId: string; body: In<typeof PostMessageRequest> }
    result: Out<typeof PostMessageResponse>
  }
  conversationEvents: {
    params: { conversationId: string; after?: number; waitMs?: number }
    result: Out<typeof ConversationEventsResponse>
  }
  listRuns: {
    params: { botId?: string; needsMe?: boolean; before?: number; limit?: number }
    result: Out<typeof ListRunsResponse>
  }
  getRun: { params: { runId: string }; result: Out<typeof RunDetail> }
  /** The live swarm board, a long poll on `after` (`inspect`). */
  runBoard: {
    params: { runId: string; after?: number; waitMs?: number }
    result: Out<typeof RunBoard>
  }
  stopRun: {
    params: { runId: string; body: In<typeof StopRunRequest> }
    result: Out<typeof StopRunResponse>
  }
  retryTask: {
    params: { runId: string; taskKey: string; body: In<typeof RetryTaskRequest> }
    result: Out<typeof RetryTaskResponse>
  }
  publishTask: {
    params: { runId: string; taskKey: string; body: In<typeof PublishTaskRequest> }
    result: Out<typeof PublishTaskResponse>
  }
  /** Ask the broker to merge this task's PR (`merge`). */
  mergeTask: {
    params: { runId: string; taskKey: string; body: In<typeof MergeTaskRequest> }
    result: Out<typeof MergeTaskResponse>
  }
  /** Re-verify a `head_changed` merge intent against the new head (`merge`). */
  reverifyMerge: {
    params: { runId: string; taskKey: string; body: In<typeof ReverifyMergeRequest> }
    result: Out<typeof ReverifyMergeResponse>
  }
  cancelMerge: {
    params: { runId: string; taskKey: string; body: In<typeof CancelMergeRequest> }
    result: Out<typeof CancelMergeResponse>
  }
  takeover: {
    params: { runId: string; taskKey: string; body: In<typeof TakeoverRequest> }
    result: Out<typeof TakeoverResponse>
  }
  handback: {
    params: { runId: string; taskKey: string; body: In<typeof HandbackRequest> }
    result: Out<typeof HandbackResponse>
  }
  inspectTree: {
    params: { runId: string; taskKey: string; sha: string; path?: string }
    result: Out<typeof InspectTreeResponse>
  }
  inspectBlob: {
    params: { runId: string; taskKey: string; sha: string; path: string }
    result: Out<typeof InspectBlobResponse>
  }
  reviewDiff: {
    params: { runId: string; taskKey: string }
    result: Out<typeof ReviewDiffResponse>
  }
  workspaceAccess: {
    params: { runId: string; workspaceId: string; body: In<typeof WorkspaceAccessRequest> }
    result: Out<typeof WorkspaceAccessResponse>
  }
  needsYou: { params: Record<string, never>; result: Out<typeof NeedsYouResponse> }
  /** Forget a takeover's kept old disk (only the person whose takeover it was). */
  dismissHandbackSaved: {
    params: { workspaceId: string; body: In<typeof DismissHandbackSavedRequest> }
    result: Out<typeof DismissHandbackSavedResponse>
  }
  /** The run a Slack link opens (`inspect` on its bot). */
  resolveRunLink: { params: { token: string }; result: Out<typeof RunLinkResponse> }
  getOrgSettings: { params: Record<string, never>; result: Out<typeof GetOrgSettingsResponse> }
  putOrgSettings: {
    params: { body: In<typeof PutOrgSettingsRequest> }
    result: Out<typeof PutOrgSettingsResponse>
  }
  decideApproval: {
    params: { approvalId: string; body: In<typeof DecideApprovalRequest> }
    result: Out<typeof DecideApprovalResponse>
  }
  answerQuestion: {
    params: { approvalId: string; body: In<typeof AnswerQuestionRequest> }
    result: Out<typeof AnswerQuestionResponse>
  }
}

export type CloudBotsOp = keyof CloudBotsOps
/** What the renderer may call; workspace access stays in main (its assertion is main's to spend). */
export type RendererCloudBotsOp = Exclude<CloudBotsOp, 'workspaceAccess'>
export type CloudBotsParams<K extends CloudBotsOp> = CloudBotsOps[K]['params']
export type CloudBotsValue<K extends CloudBotsOp> = CloudBotsOps[K]['result']

/** Desktop-side failures beside the server's codes. */
export type CloudBotsLocalErrorCode =
  /** No Orca account on this computer, or it switched mid-call. */
  | 'signed_out'
  /** The team doesn't have Orca Cloud Bots (`cloud.bots.read` is off). */
  | 'not_available'
  /** No readable answer: offline, timeout, or a body that isn't C1. */
  | 'unreachable'
  /** The team requires two-step sign-in before this account can use cloud bots. */
  | 'mfa_required'
  /** The renderer sent params main refuses (a bug, not user input). */
  | 'invalid_params'
  /** The renderer cancelled the call (`cloudBots.cancel`); nothing to show. */
  | 'cancelled'

export type CloudBotsFailure = {
  code: CloudBotsErrorCode | CloudBotsLocalErrorCode | 'unknown'
  /** The server's words, for inline errors; never shown for local codes. */
  message?: string
  retryable?: boolean
  retryAfterMs?: number
  /** The server's refinement of `code`, e.g. `no_takeover` on a `forbidden` access request. */
  reason?: string
  /** HTTP status, null when no answer arrived. */
  status: number | null
}

export type CloudBotsResult<T> = { ok: true; value: T } | { ok: false; error: CloudBotsFailure }

/** A taken-over bot workspace, opened on this device: hand `pairingCode` to the add-server path. */
export type CloudBotWorkspaceOpened = { sandboxId: string; grantId: string; pairingCode: string }

export type CloudBotTakeoverEnded = { environmentId: string; runId: string; workspaceId: string }

export const CLOUD_BOTS_IPC_CHANNELS = {
  openWorkspace: 'cloudBots:openWorkspace',
  /** Main → renderer: a taken-over workspace's access ended and its session was closed. */
  takeoverEnded: 'cloudBots:takeoverEnded',
  call: 'cloudBots:call',
  /** Renderer → main: abort the in-flight `call` with this `callId` (a long poll left behind). */
  cancel: 'cloudBots:cancel',
  /** The connector's x-orca-cloud-bots-features from its last answer; null before any. */
  features: 'cloudBots:features'
} as const

/** A renderer-made id for a cancellable `call`. */
export const CLOUD_BOTS_CALL_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
