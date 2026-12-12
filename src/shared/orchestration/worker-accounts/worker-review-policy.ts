import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { WorkerAccountGrantRef } from './worker-account-grant'

/**
 * What a coordinator hands a worker's host at start for an opted-in workspace (§7.8): which
 * reviewers run there, and the review grants their runs present (one per reviewer agent: read-only
 * git and model routes, no push). Ids only: the tokens stay in the host's grant store.
 */
export const WorkerReviewPolicy = lazyZodSchema(() =>
  z.object({
    reviewers: z
      .array(z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/))
      .min(1)
      .max(8),
    grants: z.array(WorkerAccountGrantRef).max(2)
  })
)
export type WorkerReviewPolicyValue = z.infer<typeof WorkerReviewPolicy>

/** The review bot's choice for a start: its reviewers, each with the agent it runs as (null for one
 *  that runs its own CLI on the host and needs no grant from the coordinator). */
export type WorkerReviewChoice = {
  reviewers: readonly { id: string; agent: 'claude' | 'codex' | null }[]
}

/** `orchestration.workerReviewPolicySet`: the coordinating peer changes a running worker's review
 *  policy here (new reviewers and grants), or ends it with null (opt-out). */
export const WorkerReviewPolicySetParams = lazyZodSchema(() =>
  z.object({
    dispatchId: z.string().min(1).max(200),
    review: WorkerReviewPolicy.nullable()
  })
)
