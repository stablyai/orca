import * as z from 'zod'
import {
  OperationDigest,
  OperationId,
  OperationPin,
  OperationRevision
} from './pipeline-operation-manifest'

import { TargetIdentity, TargetPin } from './pipeline-v3-target'

export { TargetIdentity as OperationInstance }

export const OperationTargetPin = TargetPin
export type OperationTargetPin = Extract<z.infer<typeof TargetPin>, { namespace: 'fixture.report' }>
export type WorkspaceCommandTarget = Extract<z.infer<typeof TargetPin>, { namespace: 'workspace' }>

export const OperationInvocation = z.strictObject({
  hostId: OperationId,
  workspaceInstanceId: OperationId,
  projectId: OperationId,
  runId: OperationId,
  visitId: OperationId,
  invocationId: OperationId,
  effectId: OperationId,
  attemptId: OperationId,
  requestId: OperationId,
  idempotencyKey: OperationId,
  definitionDigest: OperationDigest,
  sourceDigest: OperationDigest,
  buildDigest: OperationDigest,
  runRevision: OperationRevision
})
export type OperationInvocation = z.infer<typeof OperationInvocation>

export type OperationRequest = {
  operation: OperationPin
  inputs: Record<string, unknown>
} & (
  | { intent: 'read' | 'write'; targetPin: OperationTargetPin }
  | { intent: 'command'; targetPin: WorkspaceCommandTarget }
)

export const OperationEffectState = z.enum(['unknown', 'not_applied', 'applied'])
export type OperationEffectState = z.infer<typeof OperationEffectState>

export const OperationPhase = z.enum(['reserved', 'preparing', 'applying', 'settled'])
export type OperationPhase = z.infer<typeof OperationPhase>

export const OperationDisposition = z.enum([
  'blocked',
  'execution_failed',
  'invalid_result',
  'transport_failure',
  'postcondition_failed',
  'unknown',
  'interrupted',
  'owner_wait',
  'accepted'
])
export type OperationDisposition = z.infer<typeof OperationDisposition>

export const OperationEffectFact = z.strictObject({
  origin: z.literal('pipeline-operation-effects'),
  factId: OperationId,
  runId: OperationId,
  digest: OperationDigest,
  payload: z.strictObject({
    effectId: OperationId,
    visitId: OperationId,
    invocationId: OperationId,
    attemptId: OperationId,
    state: OperationEffectState,
    disposition: OperationDisposition
  })
})
export type OperationEffectFact = z.infer<typeof OperationEffectFact>

export const OperationScope = OperationInvocation.pick({
  hostId: true,
  workspaceInstanceId: true,
  projectId: true,
  runId: true,
  invocationId: true,
  effectId: true
})
export type OperationScope = z.infer<typeof OperationScope>

export const OperationObservation = z.strictObject({
  state: z.enum(['applied', 'not_applied']),
  targetReceiptId: OperationId,
  payloadDigest: OperationDigest,
  observed: TargetIdentity.nullable(),
  observedContentDigest: OperationDigest.nullable(),
  postconditions: z.record(OperationId, z.boolean())
})
export type OperationObservation = z.infer<typeof OperationObservation>

const ReceiptId = z.string().min(1).max(256)
export const OperationEffect = z.strictObject({
  receiptId: ReceiptId,
  state: OperationEffectState,
  observation: OperationObservation.nullable()
})
export type OperationEffect = z.infer<typeof OperationEffect>

const ReceiptReference = z.strictObject({ receiptId: ReceiptId, digest: OperationDigest })
export const OperationAcceptance = z.strictObject({
  receiptId: ReceiptId,
  candidateId: ReceiptId,
  execution: ReceiptReference,
  effect: ReceiptReference,
  target: TargetIdentity,
  buildDigest: OperationDigest,
  postconditions: z.record(OperationId, z.boolean()),
  output: z.record(z.string(), z.unknown()),
  outputDigest: OperationDigest
})
export type OperationAcceptance = z.infer<typeof OperationAcceptance>

export const OperationExecutionState = z.enum([
  'result',
  'execution_failed',
  'invalid_result',
  'transport_failure',
  'interrupted'
])
export type OperationExecutionState = z.infer<typeof OperationExecutionState>

export const PublicOperationReceipt = z.strictObject({
  identity: z.strictObject({
    invocation: OperationInvocation,
    operation: OperationPin,
    targetPin: TargetPin,
    payloadDigest: OperationDigest
  }),
  revision: OperationRevision,
  phase: OperationPhase,
  disposition: OperationDisposition,
  reason: z.string().nullable(),
  execution: z
    .strictObject({
      receiptId: ReceiptId,
      state: OperationExecutionState,
      exitCode: z.number().int().nullable(),
      signal: z.string().nullable(),
      timedOut: z.boolean(),
      outputTruncated: z.boolean(),
      terminationProof: z.string().nullable(),
      stdoutBytes: z.number().int().nonnegative(),
      stdoutDigest: OperationDigest.nullable()
    })
    .nullable(),
  effect: OperationEffect,
  acceptance: OperationAcceptance.nullable()
})
