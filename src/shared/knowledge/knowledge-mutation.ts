import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { knowledgeRecallContentSchema } from './knowledge-recall'
import { z } from 'zod'
import {
  knowledgeAnnotationsSchema,
  knowledgeEnvelopeSchema,
  knowledgeEvidenceSchema
} from './knowledge-record'
import type { KnowledgePublication } from './knowledge-publication'

export const knowledgeWriteFence = {
  requestId: lazyZodSchema(() => z.uuid()),
  expectedVaultId: lazyZodSchema(() => z.uuid()),
  expectedOntologyFingerprint: lazyZodSchema(() => z.string().regex(/^[a-f0-9]{64}$/))
}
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
const reason = lazyZodSchema(() => z.string().trim().min(1).max(2000))
const target = () => knowledgeRecordFenceSchema.shape
export const knowledgeMutationSchema = lazyZodSchema(() =>
  z.discriminatedUnion('operation', [
    z.strictObject({
      operation: z.literal('extract_section'),
      ...knowledgeWriteFence,
      source: knowledgeRecordFenceSchema,
      sectionStart: z.number().int().nonnegative(),
      destination: z.union([
        knowledgeRecordFenceSchema,
        z.strictObject({
          title: z.string().trim().min(1).max(200),
          type: z.string().min(1).max(64),
          aliases: envelope().aliases
        })
      ]),
      summary: z
        .string()
        .trim()
        .min(1)
        .max(500)
        .regex(/^[^\r\n]+$/),
      reason,
      evidence: z.array(knowledgeEvidenceSchema).min(1).optional()
    }),
    z
      .strictObject({
        operation: z.literal('annotate'),
        ...knowledgeWriteFence,
        ...target(),
        reason,
        annotations: knowledgeAnnotationsSchema.optional(),
        entities: envelope().entities,
        addEvidence: z.array(knowledgeEvidenceSchema).min(1).max(100).optional(),
        aliases: z
          .strictObject({
            add: z.array(z.string().trim().min(1).max(200)).min(1).max(100).optional(),
            remove: z.array(z.string().trim().min(1).max(200)).min(1).max(100).optional()
          })
          .optional()
      })
      .refine(
        (value) =>
          Object.keys(value.annotations ?? {}).length > 0 ||
          value.entities !== undefined ||
          Boolean(
            value.addEvidence?.length || value.aliases?.add?.length || value.aliases?.remove?.length
          ),
        'Knowledge annotation requires a metadata, entity, alias or evidence change'
      ),
    z
      .strictObject({
        operation: z.literal('recall'),
        ...knowledgeWriteFence,
        ...target(),
        set: knowledgeRecallContentSchema.optional(),
        clear: z.literal(true).optional()
      })
      .refine(
        (input) => Boolean(input.set) !== Boolean(input.clear),
        'Recall requires exactly one of set or clear'
      ),
    z.strictObject({
      operation: z.literal('edit_body'),
      ...knowledgeWriteFence,
      ...target(),
      start: z.number().int().nonnegative(),
      end: z.number().int().nonnegative(),
      replacement: z.string().max(48000)
    }),
    z.strictObject({
      operation: z.literal('create_claim'),
      ...knowledgeWriteFence,
      input: knowledgeAssertionDraftSchema
    }),
    z.strictObject({
      operation: z.literal('create_relationship'),
      ...knowledgeWriteFence,
      input: knowledgeAssertionDraftSchema
    }),
    z.strictObject({
      operation: z.literal('correct'),
      ...knowledgeWriteFence,
      ...target(),
      reason,
      replacement: knowledgeAssertionDraftSchema
    }),
    z.strictObject({
      operation: z.literal('withdraw'),
      ...knowledgeWriteFence,
      ...target(),
      reason
    }),
    z.strictObject({
      operation: z.literal('supersede'),
      ...knowledgeWriteFence,
      targets: z.array(knowledgeRecordFenceSchema).min(1).max(25),
      by: knowledgeRecordFenceSchema,
      reason,
      undo: z.boolean().default(false),
      undoOfRequestId: z.uuid().optional()
    }),
    z.strictObject({
      operation: z.literal('merge'),
      ...knowledgeWriteFence,
      absorbed: knowledgeRecordFenceSchema,
      survivor: knowledgeRecordFenceSchema,
      reason,
      body: z.string().max(48000).optional(),
      undo: z.boolean().default(false),
      undoOfRequestId: z.uuid().optional()
    })
  ])
)
export type KnowledgeMutation = z.infer<typeof knowledgeMutationSchema>
export type KnowledgeAssertionDraft = z.infer<typeof knowledgeAssertionDraftSchema>
export type KnowledgeRecordFence = z.infer<typeof knowledgeRecordFenceSchema>
export type PreparedKnowledgePublication = Pick<
  KnowledgePublication,
  'changes' | 'items' | 'guards' | 'impact' | 'undoOfRequestId'
>
