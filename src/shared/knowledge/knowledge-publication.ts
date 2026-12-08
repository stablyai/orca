import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { knowledgeBlobReferenceSchema } from './knowledge-attachment'
import { z } from 'zod'
import { knowledgeScopeSchema } from './knowledge-record'
import { knowledgeSourceSchema } from './knowledge-source'
import { knowledgePageBudgetSchema } from './knowledge-page-budget'

export const knowledgeManifestSchema = lazyZodSchema(() =>
  z.strictObject({
    format: z.literal('knowledge-vault-v2'),
    vaultId: z.uuid(),
    generation: z.number().int().nonnegative(),
    publicationId: z.uuid()
  })
)
export type KnowledgeManifest = z.infer<typeof knowledgeManifestSchema>
const items = lazyZodSchema(() =>
  z
    .array(
      z.strictObject({
        id: z.string().min(1),
        key: z
          .string()
          .regex(/^[a-z][a-z0-9_-]{0,39}$/)
          .optional(),
        revision: z.number().int().positive(),
        hash: z.string().regex(/^[a-f0-9]{64}$/),
        ontologyFingerprint: z.string().regex(/^[a-f0-9]{64}$/)
      })
    )
    .max(100)
)

const rememberedImpact = lazyZodSchema(() =>
  z
    .array(
      z.strictObject({
        item: z.number().int().nonnegative().max(24),
        state: z.enum(['inserted', 'duplicate']),
        id: z.string().min(1).max(200),
        subjectState: z.enum(['linked', 'ambiguous', 'missing', 'unlinked'])
      })
    )
    .max(25)
)

const impact = lazyZodSchema(() =>
  z.union([
    rememberedImpact,
    z.strictObject({
      total: z.number().int().nonnegative(),
      items: z
        .array(
          z.strictObject({
            id: z.string(),
            title: z.string().max(200),
            kind: z.string(),
            direct: z.boolean()
          })
        )
        .max(100),
      truncated: z.boolean(),
      conflicts: z.array(z.string()).max(100).optional()
    })
  ])
)

export const knowledgePublicationSchema = lazyZodSchema(() =>
  z.strictObject({
    requestId: z.uuid(),
    operation: z.string().min(1).max(100),
    payloadHash: z.string().regex(/^[a-f0-9]{64}$/),
    agentId: z.string().min(1).max(200),
    scope: knowledgeScopeSchema,
    source: knowledgeSourceSchema.optional(),
    expectedPreviousRequestId: z.uuid().optional(),
    before: knowledgeManifestSchema,
    after: knowledgeManifestSchema,
    items: items.optional(),
    impact: impact.optional(),
    undoOfRequestId: z.uuid().optional(),
    changes: z
      .array(
        z
          .strictObject({
            path: z.string().min(1).max(1000),
            beforeHash: z
              .string()
              .regex(/^[a-f0-9]{64}$/)
              .nullable(),
            bytesBase64: z
              .string()
              .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
            blob: knowledgeBlobReferenceSchema.optional(),
            beforeBytesBase64: z
              .string()
              .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/)
              .nullable()
          })
          .refine(
            (change) =>
              !change.blob ||
              (change.bytesBase64 === '' &&
                change.beforeHash === null &&
                change.beforeBytesBase64 === null &&
                /^(?:private|conversations\/[^/]+)\/artifacts\//.test(change.path)),
            'Knowledge upload references create immutable artifacts only'
          )
      )
      .min(1),
    guards: z
      .array(
        z.strictObject({
          id: z.string().min(1),
          state: z.enum(['withdrawn', 'superseded', 'restored'])
        })
      )
      .default([])
  })
)
export type KnowledgePublication = z.infer<typeof knowledgePublicationSchema>

export const knowledgePublicationReceiptSchema = lazyZodSchema(() =>
  z.strictObject({
    requestId: z.uuid(),
    operation: z.string().min(1).max(100),
    state: z.enum(['pending', 'published', 'conflicted', 'rejected']),
    budget: knowledgePageBudgetSchema.optional(),
    source: knowledgeSourceSchema.optional(),
    at: z.string().datetime(),
    agentId: z.string().min(1).max(200),
    items: items.optional(),
    impact: impact.optional(),
    undoOfRequestId: z.uuid().optional(),
    message: z.string().optional(),
    git: z.strictObject({
      state: z.enum(['pending', 'committed', 'unavailable']),
      commit: z.string().optional(),
      message: z.string().optional()
    })
  })
)
export type KnowledgePublicationReceipt = z.infer<typeof knowledgePublicationReceiptSchema>
