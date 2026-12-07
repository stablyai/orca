import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { z } from 'zod'

const digest = lazyZodSchema(() => z.string().regex(/^[a-f0-9]{16,64}$/))
export const knowledgeRecoverySchema = lazyZodSchema(() =>
  z.discriminatedUnion('operation', [
    z.strictObject({
      operation: z.literal('history'),
      id: z.string().min(1).max(200).optional(),
      limit: z.number().int().min(1).max(50).default(20),
      beforeSequence: z.number().int().positive().optional(),
      snapshotSequence: z.number().int().nonnegative().optional()
    }),
    z.strictObject({
      operation: z.literal('mutation'),
      requestId: z.uuid(),
      view: z.enum(['receipt', 'before', 'proposed', 'displaced']).default('receipt'),
      recordId: z.string().min(1).max(200).optional(),
      offset: z.number().int().nonnegative().default(0),
      maxBytes: z.number().int().min(1).max(12288).default(8192),
      expectedHash: digest.optional()
    }),
    z.strictObject({
      operation: z.literal('resume'),
      requestId: z.uuid(),
      expectedVaultId: z.uuid()
    })
  ])
)
export type KnowledgeRecovery = z.infer<typeof knowledgeRecoverySchema>
