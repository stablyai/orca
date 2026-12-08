import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { knowledgeAssertionDraftSchema, knowledgeRecordFenceSchema } from './knowledge-assertion'
import { knowledgeSavePageSchema } from './knowledge-save'

export const knowledgeBatchItemSchema = lazyZodSchema(() => {
  const key = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/)
  const fence = knowledgeRecordFenceSchema.partial().shape
  const editFence = (value: { id?: string; expectedRevision?: number; expectedHash?: string }) =>
    value.id === undefined
      ? value.expectedRevision === undefined && value.expectedHash === undefined
      : value.expectedRevision !== undefined && value.expectedHash !== undefined
  const page = knowledgeSavePageSchema.omit({
    requestId: true,
    expectedVaultId: true,
    expectedOntologyFingerprint: true
  })
  const claim = knowledgeAssertionDraftSchema.options[0].omit({ kind: true }).extend(fence)
  const relationship = knowledgeAssertionDraftSchema.options[1].omit({ kind: true }).extend(fence)
  return z.discriminatedUnion('kind', [
    z.strictObject({ key, kind: z.literal('page'), input: page.refine(editFence) }),
    z.strictObject({ key, kind: z.literal('claim'), input: claim.refine(editFence) }),
    z.strictObject({
      key,
      kind: z.literal('relationship'),
      input: relationship.refine(editFence)
    })
  ])
})

export const knowledgeBatchItemsSchema = lazyZodSchema(() =>
  z
    .array(knowledgeBatchItemSchema)
    .min(1)
    .max(25)
    .refine(
      (items) => new Set(items.map((item) => item.key)).size === items.length,
      'Duplicate batch key'
    )
    .refine(
      (items) => new TextEncoder().encode(JSON.stringify(items)).byteLength <= 1024 * 1024,
      'Knowledge batch exceeds 1 MiB'
    )
)
