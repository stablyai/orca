import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalString, requiredString } from '../rpc-param-primitives'
import { WorkerApprovalAnswerDecisionSchema } from '../../orchestration/approvals/worker-approval-payload'

// One screenful; the reason reaches the worker's agent as text.
export const APPROVAL_REASON_MAX_CHARS = 4_000

export const ApprovalAnswerParams = lazyZodSchema(() =>
  z.object({
    dispatch: requiredString('Missing --dispatch'),
    prompt: requiredString('Missing --prompt'),
    decision: WorkerApprovalAnswerDecisionSchema,
    reason: z.string().max(APPROVAL_REASON_MAX_CHARS).optional(),
    from: OptionalString,
    /** From the paired Orca coordinating this Run only: its worker on another host making this call. */
    teammateFrom: OptionalString
  })
)
