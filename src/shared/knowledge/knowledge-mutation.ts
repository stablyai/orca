import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { knowledgeRecallContentSchema } from './knowledge-recall'
import { z } from 'zod'
import {
  knowledgeAnnotationsSchema,
  knowledgeEnvelopeSchema,
  knowledgeEvidenceSchema
} from './knowledge-record'
import type { KnowledgePublication } from './knowledge-publication'
import { knowledgeAssertionDraftSchema, knowledgeRecordFenceSchema } from './knowledge-assertion'
import { knowledgeSourceSchema } from './knowledge-source'
import { knowledgeBatchItemsSchema } from './knowledge-batch'
export { knowledgeAssertionDraftSchema, knowledgeRecordFenceSchema } from './knowledge-assertion'
export type { KnowledgeAssertionDraft, KnowledgeRecordFence } from './knowledge-assertion'

export const knowledgeWriteFence = {
  requestId: lazyZodSchema(() => z.uuid()),
  expectedVaultId: lazyZodSchema(() => z.uuid()),
  expectedOntologyFingerprint: lazyZodSchema(() => z.string().regex(/^[a-f0-9]{64}$/))
}
const envelope = () => knowledgeEnvelopeSchema.shape
const reason = lazyZodSchema(() => z.string().trim().min(1).max(2000))
const target = () => knowledgeRecordFenceSchema.shape
export const knowledgeMutationSchema = lazyZodSchema(() =>
  z.discriminatedUnion('operation', [
    z
      .strictObject({
        operation: z.literal('publish_batch'),
        ...knowledgeWriteFence,
        source: knowledgeSourceSchema.optional(),
        expectedPreviousRequestId: z.uuid().optional(),
        items: knowledgeBatchItemsSchema
      })
      .refine(
        (value) => !value.expectedPreviousRequestId || Boolean(value.source),
        'Knowledge source predecessor requires a source binding'
      )
      .refine(
        (value) => new TextEncoder().encode(JSON.stringify(value)).byteLength <= 1024 * 1024,
        'Knowledge batch exceeds 1 MiB'
      ),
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
export type PreparedKnowledgePublication = Pick<
  KnowledgePublication,
  'changes' | 'items' | 'guards' | 'impact' | 'undoOfRequestId'
>
