import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import * as z from 'zod'
import { PipelineTestedEdge } from './pipeline-condition-evaluator'

const Identity = lazyZodSchema(() => z.string().min(1).max(256))
const Digest = lazyZodSchema(() => z.string().regex(/^[a-f0-9]{64}$/))
const Count = lazyZodSchema(() => z.number().int().nonnegative())
const Receipt = lazyZodSchema(() => z.strictObject({ receiptId: Identity, digest: Digest }))

const AcceptedOutput = lazyZodSchema(() =>
  z.strictObject({
    candidateId: Identity,
    outputDigest: Digest,
    evidence: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('model'), response: Receipt, evidenceDigest: Digest }),
      z.strictObject({ kind: z.literal('checks'), receipt: Receipt }),
      z.strictObject({
        kind: z.literal('operation'),
        acceptance: Receipt,
        execution: Receipt,
        effect: Receipt,
        sourceDigest: Digest,
        buildDigest: Digest
      })
    ])
  })
)
export type PipelineAcceptedOutput = z.infer<typeof AcceptedOutput>

const ProvedFailure = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('model'), receipt: Receipt }),
    z.strictObject({ kind: z.literal('checks'), receipt: Receipt }),
    z.strictObject({
      kind: z.literal('operation'),
      effect: Receipt,
      sourceDigest: Digest,
      buildDigest: Digest
    })
  ])
)
const HoldReason = lazyZodSchema(() =>
  z.enum([
    'blocked',
    'unknown',
    'interrupted',
    'owner_wait',
    'unconfirmed',
    'invalid_input',
    'invalid_plan',
    'invalid_output',
    'output_digest_mismatch',
    'unsupported_evaluator',
    'missing',
    'invalid_operand',
    'no_edge',
    'visit_limit',
    'completion'
  ])
)
export type PipelineHoldReason = z.infer<typeof HoldReason>

const Fact = lazyZodSchema(() =>
  z.discriminatedUnion('state', [
    z.strictObject({ state: z.literal('accepted'), output: AcceptedOutput }),
    z.strictObject({ state: z.literal('failed'), output: z.null(), proof: ProvedFailure }),
    z.strictObject({
      state: z.literal('hold'),
      output: z.null(),
      reason: HoldReason,
      rejectedOutput: AcceptedOutput.optional()
    })
  ])
)
export type PipelineRoutingFact = z.infer<typeof Fact>

const BoundInput = lazyZodSchema(() =>
  z.strictObject({
    key: z.string(),
    origin: z.enum(['source', 'default', 'missing']),
    sourceVisit: z
      .strictObject({
        visitId: Identity,
        invocationId: Identity,
        candidateId: Identity,
        outputDigest: Digest
      })
      .nullable()
  })
)

const ResolvedInputs = lazyZodSchema(() =>
  z.strictObject({
    runInputDigest: Digest,
    boundInputDigest: Digest.nullable(),
    bindings: z.array(BoundInput)
  })
)

export const PipelineDecisionSubject = lazyZodSchema(() =>
  z.strictObject({
    hostId: Identity,
    workspaceInstanceId: Identity,
    runId: Identity,
    runRevision: Count,
    definitionDigest: Digest,
    visitId: Identity,
    stageId: Identity,
    invocationId: Identity.nullable()
  })
)
export type PipelineDecisionSubject = z.infer<typeof PipelineDecisionSubject>

const VisitBudget = lazyZodSchema(() =>
  z.strictObject({
    totalVisits: Count,
    stageVisits: Count,
    maxVisits: Count,
    stageMaxVisits: Count
  })
)

const Completion = lazyZodSchema(() =>
  z.discriminatedUnion('state', [
    z.strictObject({
      state: z.literal('approved'),
      exportsDigest: Digest,
      bindings: z.array(BoundInput)
    }),
    z.strictObject({ state: z.literal('hold'), reason: Identity, bindings: z.array(BoundInput) })
  ])
)
export type PipelineCompletionFact = z.infer<typeof Completion>

const Decision = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('next'), edgeId: Identity, stageId: Identity }),
    z.strictObject({
      kind: z.literal('terminal'),
      edgeId: Identity.nullable(),
      end: z.enum(['completed', 'failed'])
    }),
    z.strictObject({ kind: z.literal('hold'), edgeId: Identity.nullable(), reason: HoldReason })
  ])
)

export const PipelineDecisionRecord = lazyZodSchema(() =>
  z.strictObject({
    schemaVersion: z.literal(1),
    subject: PipelineDecisionSubject,
    router: Identity,
    conditionEvaluator: Identity.nullable(),
    fact: Fact,
    inputs: ResolvedInputs,
    tested: z.array(PipelineTestedEdge),
    budget: VisitBudget.nullable(),
    completion: Completion.nullable(),
    decision: Decision
  })
)
export type PipelineDecisionRecord = z.infer<typeof PipelineDecisionRecord>
