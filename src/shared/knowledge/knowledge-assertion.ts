import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { z } from 'zod'
import { knowledgeEnvelopeSchema, knowledgeEvidenceSchema } from './knowledge-record'

export const knowledgeRecordFenceSchema = lazyZodSchema(() =>
  z.strictObject({
    id: z.string().min(1).max(200),
    expectedRevision: z.number().int().positive(),
    expectedHash: z.string().regex(/^[a-f0-9]{16,64}$/)
  })
)
const envelope = () => knowledgeEnvelopeSchema.shape
const assertion = () => ({
  title: lazyZodSchema(() => z.string().min(1).max(200).optional()),
  body: lazyZodSchema(() => z.string().max(48000).optional()),
  attribution: envelope().attribution,
  evidence: lazyZodSchema(() => z.array(knowledgeEvidenceSchema).optional()),
  aliases: envelope().aliases,
  tags: envelope().tags,
  dependencies: envelope().dependencies,
  fields: envelope().fields,
  valid_from: envelope().valid_from,
  valid_until: envelope().valid_until,
  expires_at: envelope().expires_at,
  metadata: lazyZodSchema(() => z.record(z.string(), z.unknown()).optional())
})
export const knowledgeAssertionDraftSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('claim'),
      ...assertion(),
      claim_kind: envelope().claim_kind,
      assertion_origin: envelope().assertion_origin,
      entities: envelope().entities,
      source_page: envelope().source_page,
      subject_hint: envelope().subject_hint,
      occurred_at: envelope().occurred_at,
      claim_occurrence: envelope().claim_occurrence,
      owner: envelope().owner,
      due_at: envelope().due_at,
      source_event: envelope().source_event
    }),
    z.strictObject({
      kind: z.literal('relationship'),
      ...assertion(),
      from: envelope().from,
      to: envelope().to,
      label: envelope().label
    })
  ])
)
export type KnowledgeAssertionDraft = z.infer<typeof knowledgeAssertionDraftSchema>
export type KnowledgeRecordFence = z.infer<typeof knowledgeRecordFenceSchema>
