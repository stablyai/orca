import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { z } from 'zod'

const utcTimestamp = lazyZodSchema(() =>
  z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/)
)
const recordId = lazyZodSchema(() => z.string().min(1).max(200))
const ids = lazyZodSchema(() => z.array(recordId).max(100))
const names = lazyZodSchema(() => z.array(z.string().max(200)).max(100))
const digest = lazyZodSchema(() => z.string().regex(/^[a-f0-9]{64}$/))

export const knowledgeScopeSchema = lazyZodSchema(() =>
  z.discriminatedUnion('visibility', [
    z.strictObject({ visibility: z.literal('private') }),
    z.strictObject({ visibility: z.literal('conversation'), sessionId: z.uuid() })
  ])
)
export type KnowledgeScope = z.infer<typeof knowledgeScopeSchema>

export const knowledgeEvidenceSchema = lazyZodSchema(() =>
  z
    .object({
      source: digest.optional(),
      path: z.string().min(1).max(500).optional(),
      sha256: digest.optional(),
      start_line: z.number().int().positive().optional(),
      end_line: z.number().int().positive().optional(),
      quote: z.string().optional(),
      attribution: z.string().max(1000).optional()
    })
    .passthrough()
    .refine((value) => value.source !== undefined || (value.path && value.sha256), {
      message: 'Evidence requires a source descriptor or a retained path and SHA-256'
    })
    .refine(
      (value) =>
        value.end_line === undefined ||
        (value.start_line !== undefined && value.end_line >= value.start_line),
      { message: 'Evidence line range must have an inclusive start before its end' }
    )
)
export type KnowledgeEvidence = z.infer<typeof knowledgeEvidenceSchema>

const supportedBasis = {
  basis: lazyZodSchema(() => z.string().trim().min(1).max(1000)),
  evidence: lazyZodSchema(() => z.array(knowledgeEvidenceSchema).min(1).max(20))
}
export const knowledgeAnnotationsSchema = lazyZodSchema(() =>
  z.strictObject({
    record_class: z.enum(['production', 'fixture']).optional(),
    source_page: recordId.optional(),
    source_event: z.boolean().optional(),
    identity: z
      .strictObject({
        status: z.enum(['partial', 'resolved']),
        context: z.string().trim().min(1).max(1000),
        candidates: z
          .array(z.strictObject({ id: recordId, ...supportedBasis }))
          .max(10)
          .optional()
      })
      .optional(),
    attribution_confidence: z
      .strictObject({
        level: z.enum(['high', 'medium', 'low']),
        ...supportedBasis
      })
      .optional(),
    continuity: z
      .array(
        z.strictObject({
          id: recordId,
          relation: z.enum(['reaffirms', 'updates', 'contradicts']),
          ...supportedBasis
        })
      )
      .max(50)
      .optional()
  })
)

export const knowledgeEnvelopeSchema = lazyZodSchema(() =>
  z
    .object({
      ...knowledgeAnnotationsSchema.shape,
      format: z.literal('knowledge-record-v1'),
      id: recordId,
      revision: z.number().int().positive(),
      kind: z.enum(['page', 'claim', 'relationship']),
      title: z.string().min(1),
      recorded_at: utcTimestamp,
      updated_at: utcTimestamp,
      scope: knowledgeScopeSchema,
      lifecycle: z.enum(['active', 'superseded', 'withdrawn', 'merged']),
      aliases: names.optional(),
      tags: names.optional(),
      dependencies: ids.optional(),
      type: z.string().min(1).optional(),
      fields: z.record(z.string(), z.unknown()).optional(),
      claim_kind: z
        .enum(['fact', 'preference', 'decision', 'commitment', 'event', 'belief'])
        .optional(),
      assertion_origin: z.enum(['source', 'user_belief', 'agent_inference']).optional(),
      attribution: z.string().max(1000).optional(),
      evidence: z.array(knowledgeEvidenceSchema).optional(),
      entities: ids.optional(),
      subject_hint: z.string().optional(),
      occurred_at: z.string().optional(),
      claim_occurrence: z.unknown().optional(),
      owner: recordId.optional(),
      due_at: z.string().optional(),
      valid_from: utcTimestamp.optional(),
      valid_until: utcTimestamp.optional(),
      expires_at: utcTimestamp.optional(),
      from: recordId.optional(),
      to: recordId.optional(),
      label: z.string().min(1).optional(),
      supersedes: recordId.optional(),
      superseded_by: recordId.optional(),
      merged_into: recordId.optional(),
      recall: z.unknown().optional()
    })
    .passthrough()
)
export type KnowledgeEnvelope = z.infer<typeof knowledgeEnvelopeSchema>

export type KnowledgeRecord = {
  path: string
  metadata: KnowledgeEnvelope
  body: string
  raw: string
  hash: string
}

export type KnowledgeDiagnostic = { path: string; code: string; message: string }

export function sameKnowledgeScope(left: KnowledgeScope, right: KnowledgeScope): boolean {
  return (
    left.visibility === right.visibility &&
    (left.visibility === 'private' ||
      (right.visibility === 'conversation' && left.sessionId === right.sessionId))
  )
}
