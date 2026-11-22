// C1: broker-owned merge intents (DESIGN 7.6, rev 3.6). Orca holds the intent and submits a
// head-checked merge, or enqueues on a merge-queue branch; native auto-merge is never armed. One
// active intent per PR; a new head moves it to `head_changed` until it is re-verified. Rules: see
// cloud-bots-wire.ts.
import * as z from 'zod'
import {
  EpochMs,
  GitSha,
  RequestId,
  UserId,
  WireVersion,
  openEnum
} from './cloud-bots-wire-primitives'

export const MERGE_INTENT_STATES = [
  'pending',
  'submitting',
  'queued',
  'merged',
  'blocked',
  'head_changed',
  'disarming',
  'disarmed',
  'expired',
  'uncertain'
] as const

export const MergeIntentView = z.looseObject({
  intentId: z.string().regex(/^cbn_[0-9a-f]{24}$/),
  /**
   * `chat` (someone asked in the thread; the only source gated by `allowChatIntents`), `standing`
   * (the policy), `now` (the merge route, older servers), or `app` (the merge route, any `when`).
   */
  source: openEnum(['chat', 'standing', 'now', 'app']),
  requestedBy: UserId.nullable().optional(),
  headSha: GitSha,
  /** Resolved by the broker from the base branch. */
  path: openEnum(['direct', 'queue']).nullable().optional(),
  state: openEnum(MERGE_INTENT_STATES),
  blockers: z.array(
    z.looseObject({
      kind: openEnum(['check', 'review', 'conflict', 'queue', 'protection']),
      name: z.string(),
      detail: z.string().optional()
    })
  ),
  mergeSha: GitSha.nullable().optional(),
  disarmedBy: openEnum(['orca', 'github_user']).nullable().optional(),
  expiresAt: EpochMs
})
export type MergeIntentView = z.infer<typeof MergeIntentView>

// POST /v1/cloud-bots/runs/:runId/tasks/:taskKey/merge: needs `merge`. `checks_pass` waits for the
// base branch's rules; `now` submits as soon as they already pass.
export const MergeTaskRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  when: z.enum(['checks_pass', 'now'])
})
export const MergeTaskResponse = z.looseObject({ intent: MergeIntentView })

// POST .../tasks/:taskKey/merge/reverify: re-verify a `head_changed` intent against the new head.
export const ReverifyMergeRequest = z.strictObject({ v: WireVersion, requestId: RequestId })
export const ReverifyMergeResponse = MergeTaskResponse

// POST .../tasks/:taskKey/merge/cancel: disarm (`operate`); dequeues when queued.
export const CancelMergeRequest = z.strictObject({ v: WireVersion, requestId: RequestId })
export const CancelMergeResponse = MergeTaskResponse
