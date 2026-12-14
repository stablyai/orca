// C1: conversations, Needs-you and approvals (DESIGN 5.1). Rules: see cloud-bots-wire.ts.
import * as z from 'zod'
import { PublicationView, RunSummary } from './cloud-bots-run-wire'
import {
  ApprovalId,
  BotId,
  ConversationId,
  EpochMs,
  EventId,
  GitSha,
  RequestId,
  RunId,
  Sha256Hex,
  TaskKey,
  TurnId,
  MemoryId,
  UserId,
  WorkspaceId,
  WireVersion,
  openEnum
} from './cloud-bots-wire-primitives'

// ---------------------------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------------------------

/** The durable receipt of an accepted message (DESIGN 4.2 step 8). */
export const IntakeReceipt = z.looseObject({
  eventId: EventId,
  receivedAt: EpochMs,
  disposition: openEnum(['accepted', 'duplicate'])
})

export const MessageText = z.string().trim().min(1).max(32_000)

// POST /v1/cloud-bots/:botId/conversations (202)
export const StartConversationRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  text: MessageText,
  /** `off`: the run ends on its work ref with no PR (per-run `pr=off`); `.../publish` can open it later. */
  publish: z.literal('off').optional()
})
export const StartConversationResponse = z.looseObject({
  conversationId: ConversationId,
  runId: RunId,
  turnId: TurnId,
  receipt: IntakeReceipt
})

// POST /v1/cloud-bots/conversations/:cid/messages (202)
export const PostMessageRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  text: MessageText
})
export const PostMessageResponse = z.looseObject({
  /** null when the message joined a turn that is already queued. */
  turnId: TurnId.nullable(),
  receipt: IntakeReceipt
})

export const TRANSCRIPT_EVENT_KINDS = [
  'message',
  'reply',
  'status',
  'plan',
  'task',
  'question',
  'answer',
  'decision',
  'publication',
  'notice',
  /** A person handed the workspace back to the bot (server-written, for display). */
  'handback'
] as const

export const TranscriptEvent = z.looseObject({
  seq: z.number().int().positive(),
  kind: openEnum(TRANSCRIPT_EVENT_KINDS),
  audience: openEnum(['public', 'members', 'private']),
  /** Plain text the server rendered or the author wrote; never HTML. */
  body: z.string(),
  turnId: TurnId.nullable().optional(),
  runId: RunId.nullable().optional(),
  artifactId: z.string().nullable().optional(),
  author: z
    .looseObject({
      kind: openEnum(['user', 'bot', 'system']),
      userId: UserId.optional(),
      display: z.string()
    })
    .optional(),
  createdAt: EpochMs
})
export type TranscriptEvent = z.infer<typeof TranscriptEvent>

// GET /v1/cloud-bots/conversations/:cid/events?after&waitMs<=25000
export const CONVERSATION_EVENTS_MAX_WAIT_MS = 25_000
export const ConversationEventsQuery = z.strictObject({
  after: z.coerce.number().int().nonnegative().optional(),
  waitMs: z.coerce.number().int().min(0).max(CONVERSATION_EVENTS_MAX_WAIT_MS).optional()
})
export const ConversationEventsResponse = z.looseObject({
  events: z.array(TranscriptEvent),
  /** Pass as `after` on the next poll. */
  next: z.number().int().nonnegative(),
  run: RunSummary.nullable()
})

// ---------------------------------------------------------------------------------------------
// Run links
// ---------------------------------------------------------------------------------------------

/**
 * The opaque token of a Slack link `<connector>/cb/<token>` (DESIGN 4.2): 128 random bits, base64url.
 * The signed-out page hands it to Orca as `orca://cloud-bots/link?t=<token>`; the desktop resolves it
 * signed in below. It names nothing on its own.
 */
export const RunLinkToken = z
  .string()
  .regex(/^[A-Za-z0-9_-]{22}$/, 'expected a 22-character link token')
export const CLOUD_BOTS_LINK_DEEP_LINK = 'orca://cloud-bots/link'

// GET /v1/cloud-bots/links/:token: the run the link opens, for a reader holding `inspect` on its
// bot. `capability_required` (403) without it; `not_found` (404) for an unknown or revoked link and
// for another team's, alike.
export const RunLinkResponse = z.looseObject({
  runId: RunId,
  botId: BotId,
  conversationId: ConversationId
})

// ---------------------------------------------------------------------------------------------
// Needs-you and approvals
// ---------------------------------------------------------------------------------------------

export const APPROVAL_KINDS = ['publish', 'question', 'blocker', 'memory'] as const
export const APPROVAL_STATES = [
  'pending',
  'approved',
  'publishing',
  'published',
  'rejected',
  'answered',
  'stale',
  'expired'
] as const

/** The values the approver was shown and must send back (DESIGN 7.2). */
export const ApprovalBindingView = z.looseObject({
  repoFullName: z.string(),
  baseRef: z.string(),
  baseSha: GitSha,
  headSha: GitSha,
  diffSha256: Sha256Hex,
  filesChanged: z.number().int().nonnegative(),
  reviewId: z.string()
})

export const ApprovalView = z.looseObject({
  approvalId: ApprovalId,
  runId: RunId,
  taskKey: TaskKey.nullable().optional(),
  kind: openEnum(APPROVAL_KINDS),
  state: openEnum(APPROVAL_STATES),
  prompt: z.string(),
  binding: ApprovalBindingView.nullable().optional(),
  requestedAt: EpochMs,
  decidedByUserId: UserId.nullable().optional(),
  decidedAt: EpochMs.nullable().optional(),
  decision: z.string().nullable().optional()
})
export type ApprovalView = z.infer<typeof ApprovalView>

export const NEEDS_YOU_KINDS = [
  'question',
  'review',
  'blocker',
  'uncertain_publication',
  'closed_pr',
  /** "<bot> needs a new agent login": shown to the holder and configure holders (DESIGN 6.5.1). */
  'agent_login_needed',
  /** A pending holder designation addressed to the caller: accept with PUT .../agent-login. */
  'agent_login_invitation',
  /** A run's attempt couldn't verify the holder's login: retry, or recheck the login. */
  'agent_login_unverified',
  'merge_blocked',
  'merge_uncertain',
  'merge_unavailable',
  /** The diff touches protected paths, so it is never merged automatically (DESIGN 7.7). */
  'protected_paths',
  /** An asker must link a GitHub identity for the `orca/approval` check (DESIGN 7.5). */
  'link_github_identity',
  /** The bot proposed a memory note; an approver keeps, edits or rejects it. */
  'memory_proposal',
  /**
   * Work saved from a takeover before the bot's forced checkout; shown only to that person
   * (actions `open_saved_work`, `dismiss`).
   */
  'handback_saved',
  /**
   * Informational, no actions: a teammate's access to a task ended (member removed, or operate
   * lost) and the bot resumed. Sent to the run's requester after a forced handback.
   */
  'takeover_ended',
  'merge_head_changed',
  'merge_unverifiable',
  /** The diff changes CI workflows, which a bot never merges (DESIGN 7.7). */
  'workflow_change_needs_human',
  /**
   * A cloud bot's Slack app was made with a member's Slack grant that no longer serves this team
   * (withdrawn, or the member left). Updates to the app stop; delivery through the installed app is
   * unaffected. Bot-level, no runId; `slackTeamId` names the workspace (action `open_settings`).
   */
  'slack_grant_needed'
] as const

export const NeedsYouItem = z.looseObject({
  kind: openEnum(NEEDS_YOU_KINDS),
  botId: BotId,
  /** Absent for bot-level items such as `agent_login_needed` and `agent_login_invitation`. */
  runId: RunId.optional(),
  taskKey: TaskKey.nullable().optional(),
  title: z.string(),
  createdAt: EpochMs,
  approval: ApprovalView.optional(),
  publication: PublicationView.optional(),
  /** `memory_proposal`: the note; its `approval` has kind `memory`. */
  memoryId: MemoryId.optional(),
  /** `slack_grant_needed`: the Slack workspace whose app needs a current member's grant. */
  slackTeamId: z.string().min(1).max(32).optional(),
  /** `handback_saved`: the workspace and the work kept on its local ref. */
  workspaceId: WorkspaceId.optional(),
  saved: z
    .looseObject({
      /** The old allocation kept read-only; absent once it's gone (then only `dismiss`). */
      sandboxId: z.string().nullable(),
      retainUntil: EpochMs.nullable(),
      dirtyFiles: z.number().int().nonnegative().nullable().optional(),
      unpushedCommits: z.number().int().nonnegative().nullable().optional()
    })
    .optional(),
  /**
   * `takeover_ended` after someone else handed the caller's takeover back (G-43): who did, for the client
   * to name (titles never carry an id), and whether the caller's unpushed work stays on the old worktree.
   */
  byUserId: UserId.nullable().optional(),
  keptWork: z.boolean().optional(),
  /** What the caller may do here, as the server decided (for example `answer`, `approve`, `check_again`). */
  actions: z.array(z.string())
})
export type NeedsYouItem = z.infer<typeof NeedsYouItem>

// GET /v1/cloud-bots/needs-you
export const NeedsYouResponse = z.looseObject({ items: z.array(NeedsYouItem) })

// POST /v1/cloud-bots/approvals/:approvalId/decision
export const DecideApprovalRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  decision: z.enum(['approve', 'reject', 'request_changes']),
  expectedHeadSha: GitSha,
  expectedDiffSha256: Sha256Hex,
  note: z.string().max(4_000).optional()
})
export type DecideApprovalRequest = z.infer<typeof DecideApprovalRequest>
export const DecideApprovalResponse = z.looseObject({
  approval: ApprovalView,
  publication: PublicationView.optional()
})

// POST /v1/cloud-bots/approvals/:approvalId/answer (questions only)
export const AnswerQuestionRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  answer: MessageText
})
export const AnswerQuestionResponse = z.looseObject({ approval: ApprovalView })
