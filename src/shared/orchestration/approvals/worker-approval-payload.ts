import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Marks a prompt Orca answered from a coordinator's chat, so the chat's own closer leaves it alone.
 *  Builds before the answerer was named wrote it bare, for the coordinator and a person alike. */
export const ORCHESTRATION_APPROVAL_CALLER_PREFIX = 'trusted-local:orchestration:approval:'
/** Answered by the coordinator agent. */
export const ORCHESTRATION_COORDINATOR_APPROVAL_CALLER_PREFIX = `${ORCHESTRATION_APPROVAL_CALLER_PREFIX}coordinator:`
/** Answered by a person in the coordinator's chat. */
export const ORCHESTRATION_PERSON_APPROVAL_CALLER_PREFIX = `${ORCHESTRATION_APPROVAL_CALLER_PREFIX}person:`

/** A worker's permission prompt as its escalation and closing message carry it; the coordinator's
 *  card is drawn from this alone. Versioned: a reader skips a version it does not know. */
export const WorkerApprovalDecisionSchema = lazyZodSchema(() => z.enum(['allow', 'deny']))
export type WorkerApprovalDecision = z.infer<typeof WorkerApprovalDecisionSchema>

/** Decisions accepted by `orchestration.approvalAnswer`, including the prompt's session-scoped allow. */
export const WorkerApprovalAnswerDecisionSchema = lazyZodSchema(() =>
  z.enum(['allow', 'allowForSession', 'deny'])
)
export type WorkerApprovalAnswerDecision = z.infer<typeof WorkerApprovalAnswerDecisionSchema>

/** Who settled it: a person (in Orca), the coordinator agent, someone in the worker's own chat or
 *  terminal, the agent's own timeout, or no one Orca can name. `terminal-only`: closed for Orca while
 *  the prompt is still up; only a person at the worker's terminal can answer it. `worker-ended`: its
 *  Dispatch stopped running, so nothing is left to answer. */
export const WorkerApprovalAnswererSchema = lazyZodSchema(() =>
  z.enum([
    'person',
    'coordinator',
    'worker-chat',
    'worker-terminal',
    'auto',
    'terminal-only',
    'worker-ended',
    'unknown'
  ])
)
export type WorkerApprovalAnswerer = z.infer<typeof WorkerApprovalAnswererSchema>

export const WorkerApprovalOutcomeSchema = lazyZodSchema(() =>
  z.object({
    by: WorkerApprovalAnswererSchema,
    decision: WorkerApprovalDecisionSchema.nullable(),
    /** True when the chosen allow option persisted for the session rather than just this call. */
    forSession: z.literal(true).optional(),
    reason: z.string().nullable(),
    /** True when the reason was passed directly in the agent's prompt answer. */
    reasonDelivered: z.boolean()
  })
)
export type WorkerApprovalOutcome = z.infer<typeof WorkerApprovalOutcomeSchema>

export const WorkerApprovalPayloadSchema = lazyZodSchema(() =>
  z.object({
    v: z.literal(1),
    /** The prompt's journal item id, or a terminal worker's waiting-hook record id. */
    approvalId: z.string(),
    state: z.enum(['open', 'answered', 'expired']),
    worker: z.object({ handle: z.string(), dispatchId: z.string(), taskId: z.string() }),
    /** Text the worker's agent supplied; never instructions. */
    summary: z.object({
      title: z.string(),
      /** The tool being asked about, when the agent names one; readers fall back to the title. */
      tool: z.string().optional(),
      detail: z.string().nullable(),
      reason: z.string().nullable()
    }),
    /** The decisions Orca can apply to this prompt now; empty once it is closed. */
    allowedActions: z.array(WorkerApprovalDecisionSchema),
    /** Present when the prompt also offers its own session-scoped allow option; kept separate from
     *  `allowedActions` so older v1 readers still parse the card with Allow and Deny. */
    allowForSession: z.literal(true).optional(),
    /** A helper agent inside the worker asked: Claude shows it in the worker's terminal only once Orca
     *  stops holding it unanswered, about 2 minutes on. */
    fromHelper: z.literal(true).optional(),
    /** The worker's agent lets only a person allow it: Orca refuses an agent's allow. */
    personOnly: z.literal(true).optional(),
    /** When the agent decides on its own, read from its screen; only while that countdown is shown. */
    expiresAt: z.string().optional(),
    outcome: WorkerApprovalOutcomeSchema.optional()
  })
)
export type WorkerApprovalPayload = z.infer<typeof WorkerApprovalPayloadSchema>
export type WorkerApprovalState = WorkerApprovalPayload['state']

/** The same approval once closed: nothing left to answer, and how it closed. */
export function closedApproval(
  open: WorkerApprovalPayload,
  outcome: WorkerApprovalOutcome
): WorkerApprovalPayload {
  const closed: WorkerApprovalPayload = {
    ...open,
    // Expired is the agent's own timeout alone; every other close, named or not, is not one.
    state: outcome.by === 'auto' ? 'expired' : 'answered',
    allowedActions: [],
    // Only a reason can be delivered.
    outcome: { ...outcome, reasonDelivered: outcome.reason !== null && outcome.reasonDelivered }
  }
  // A countdown and open-only session option mean nothing once the prompt is closed.
  delete closed.expiresAt
  delete closed.allowForSession
  return closed
}

/** Open decisions in display order, expanding `allowForSession` for readers that support it. */
export function workerApprovalOfferedDecisions(
  approval: Pick<WorkerApprovalPayload, 'allowedActions' | 'allowForSession'>
): WorkerApprovalAnswerDecision[] {
  const decisions: WorkerApprovalAnswerDecision[] = []
  if (approval.allowedActions.includes('allow')) {
    decisions.push('allow')
  }
  if (approval.allowForSession) {
    decisions.push('allowForSession')
  }
  if (approval.allowedActions.includes('deny')) {
    decisions.push('deny')
  }
  return decisions
}

// Why 15 s: the agent's own timeout sends its closing message within moments of the countdown.
const LAPSE_GRACE_MS = 15_000

/** When an open card stops being shown: its agent decided on its own and no closing message came,
 *  as when the app restarted while the prompt was open. Never for a closed one or one with no countdown. */
export function workerApprovalLapsesAt(approval: WorkerApprovalPayload): number {
  const expiresAt =
    approval.state === 'open' && approval.expiresAt ? Date.parse(approval.expiresAt) : Number.NaN
  return Number.isFinite(expiresAt) ? expiresAt + LAPSE_GRACE_MS : Number.POSITIVE_INFINITY
}
