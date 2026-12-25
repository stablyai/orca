import * as z from 'zod'
import { isPublicOrchestrationAddress } from './mailbox/orchestration-agent-reference'
import { WorkerApprovalPayloadSchema } from './approvals/worker-approval-payload'
import { parseOrcaSessionAddress } from '../agent-session/identity/orca-session-address'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const CrewParty = lazyZodSchema(() => z.string().refine(isPublicOrchestrationAddress))
const CrewRowApproval = lazyZodSchema(() =>
  z.object({
    approval: WorkerApprovalPayloadSchema,
    at: z.string(),
    /** When the worker asked: where its card sits in the chat, open or answered. */
    askedAt: z.string().optional()
  })
)
export const CrewRow = lazyZodSchema(() =>
  z.object({
    partyKey: z.string(),
    role: z.enum(['manager', 'worker', 'peer']),
    label: z.string(),
    agentKind: z.string(),
    hostLabel: z.string().optional(),
    status: z.string(),
    task: z.object({ title: z.string(), state: z.string() }).optional(),
    progress: z.string().optional(),
    latest: z
      .object({
        direction: z.enum(['to', 'from']),
        preview: z.string(),
        at: z.string(),
        sequence: z.number()
      })
      .optional(),
    /** The party's newest message to the viewer; `latest` may be a newer one the viewer sent. */
    reply: z.object({ preview: z.string(), at: z.string(), sequence: z.number() }).optional(),
    pendingQuestion: z.object({ preview: z.string(), at: z.string() }).optional(),
    /** This worker's permission prompts addressed to the viewing party, each as its newest message: open ones, and recent receipts. */
    approvals: z.array(CrewRowApproval).optional(),
    sendAddress: CrewParty.optional(),
    openTarget: z
      .discriminatedUnion('kind', [
        z.object({ kind: z.literal('chat'), sessionId: z.string(), worktreeId: z.string() }),
        z.object({ kind: z.literal('terminal'), handle: z.string() }),
        z.object({ kind: z.literal('dispatch'), address: z.string() })
      ])
      .optional()
  })
)
export type OrchestrationCrewRow = z.infer<typeof CrewRow>
export const CrewSnapshot = lazyZodSchema(() =>
  z.object({
    status: z.enum(['ok', 'unknown']),
    sections: z.object({
      managedBy: z.array(CrewRow),
      managing: z.array(CrewRow),
      talkingWith: z.array(CrewRow)
    })
  })
)
export type OrchestrationCrewSnapshot = z.infer<typeof CrewSnapshot>

/** A chat coordinator's worker approvals alone. */
export const WorkerApprovalsSubscribeParams = lazyZodSchema(() =>
  z.object({
    party: CrewParty.refine((party) => parseOrcaSessionAddress(party) !== null)
  })
)
/** Ends one approvals stream on this connection, named by its subscribe request's id. */
export const WorkerApprovalsUnsubscribeParams = lazyZodSchema(() =>
  z.object({ subscriptionId: z.string().min(1) })
)
export const WorkerApprovalEntry = lazyZodSchema(() =>
  CrewRowApproval.extend({
    worker: CrewRow.omit({ approvals: true })
  })
)
export type OrchestrationWorkerApprovalEntry = z.infer<typeof WorkerApprovalEntry>
export const WorkerApprovalsFrame = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('begin') }),
    // One approval per frame: a frame stays small whatever the count.
    z.object({ type: z.literal('approval'), entry: WorkerApprovalEntry }),
    z.object({ type: z.literal('complete') }),
    z.object({ type: z.literal('end') })
  ])
)
export type OrchestrationWorkerApprovalsFrame = z.infer<typeof WorkerApprovalsFrame>
export function emptyCrew(status: 'ok' | 'unknown'): OrchestrationCrewSnapshot {
  return { status, sections: { managedBy: [], managing: [], talkingWith: [] } }
}
