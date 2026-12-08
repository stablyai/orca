import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { z } from 'zod'
import { knowledgeEvidenceSchema } from './knowledge-record'

const hash = lazyZodSchema(() => z.string().regex(/^[a-f0-9]{16,64}$/))
export const knowledgeSavePageSchema = lazyZodSchema(() =>
  z.strictObject({
    requestId: z.uuid().optional(),
    expectedVaultId: z.uuid(),
    expectedOntologyFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    id: z.string().min(1).max(200).optional(),
    expectedRevision: z.number().int().positive().optional(),
    expectedHash: hash.optional(),
    title: z.string().min(1).max(200).optional(),
    type: z.string().min(1).max(64).optional(),
    body: z.string().max(48000).optional(),
    fields: z.record(z.string(), z.unknown()).optional(),
    aliases: z.array(z.string().max(200)).max(100).optional(),
    tags: z.array(z.string().max(200)).max(100).optional(),
    dependencies: z.array(z.string().min(1).max(200)).max(100).optional(),
    evidence: z.array(knowledgeEvidenceSchema).optional(),
    metadata: z.record(z.string(), z.unknown()).optional()
  })
)
export type KnowledgeSavePageInput = z.infer<typeof knowledgeSavePageSchema>
