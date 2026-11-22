// C1: bot memory (DESIGN 6.4, WS-14). The lead proposes a note (`memory_propose`); it becomes a
// `memory_proposal` Needs-you item and is kept only after an approver approves it, optionally
// edited. Rules: see cloud-bots-wire.ts.
import * as z from 'zod'
import {
  ApprovalId,
  BotId,
  EpochMs,
  RequestId,
  RunId,
  UserId,
  WireVersion,
  openEnum
} from './cloud-bots-wire-primitives'

export const MEMORY_STATES = ['proposed', 'approved', 'rejected', 'deleted'] as const
export const MemoryText = z.string().trim().min(1).max(1_000)

export const MemoryView = z.looseObject({
  memoryId: z.string().min(1).max(64),
  botId: BotId,
  text: z.string(),
  why: z.string().nullable(),
  state: openEnum(MEMORY_STATES),
  sourceRunId: RunId.nullable(),
  /** Where the proposing conversation ran; private context never leaves it without approval. */
  sourceAudience: openEnum(['dm', 'private', 'orca', 'shared']),
  approvalId: ApprovalId.nullable(),
  proposedAt: EpochMs,
  decidedByUserId: UserId.nullable(),
  decidedAt: EpochMs.nullable()
})
export type MemoryView = z.infer<typeof MemoryView>

// GET /v1/cloud-bots/:botId/memory
export const ListMemoryResponse = z.looseObject({ memory: z.array(MemoryView) })

// POST /v1/cloud-bots/memory/:memoryId/decision. An already decided note is 409 `approval_stale`.
export const DecideMemoryRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  decision: z.enum(['approve', 'reject']),
  /** Approve an edited note. */
  text: MemoryText.optional()
})
export const DecideMemoryResponse = z.looseObject({ memory: MemoryView })

// DELETE /v1/cloud-bots/:botId/memory/:memoryId {v, requestId}
export const DeleteMemoryRequest = z.strictObject({ v: WireVersion, requestId: RequestId })
export const DeleteMemoryResponse = z.looseObject({ deleted: z.literal(true) })
