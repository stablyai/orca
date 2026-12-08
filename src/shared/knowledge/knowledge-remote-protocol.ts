import { knowledgeRelinkSchema } from './knowledge-relink'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { knowledgeAccessStampSchema } from './knowledge-access'
import { knowledgeUploadSchema } from './knowledge-attachment'
import { knowledgeMemoryFlushSchema } from './knowledge-memory-flush'
import { knowledgeFederatedOriginSchema } from './knowledge-federated-origin'
import { z } from 'zod'
import { knowledgeQuerySchema } from './knowledge-query'
import { knowledgeSavePageSchema } from './knowledge-save'
import { knowledgeRememberSchema } from './knowledge-remember'
import { knowledgeMutationSchema } from './knowledge-mutation'
import { knowledgeRecoverySchema } from './knowledge-recovery'
import { knowledgeMemoryContextInputSchema } from './knowledge-memory-context'

export const knowledgeRemoteSessionContextSchema = lazyZodSchema(() =>
  z.strictObject({
    at: z.number().int().nonnegative(),
    includeIndex: z.boolean(),
    initialContext: z.boolean().default(false),
    includeRecall: z.boolean().default(false),
    heldIndexKey: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    contextKey: z.string().regex(/^[a-f0-9]{64}$/),
    message: z.string().max(100000)
  })
)

export const knowledgeRemoteWorkerOperationSchema = lazyZodSchema(() =>
  z.discriminatedUnion('operation', [
    z.strictObject({ operation: z.literal('query'), input: knowledgeQuerySchema }),
    z.strictObject({ operation: z.literal('attach'), input: knowledgeUploadSchema }),
    z.strictObject({
      operation: z.literal('attachPinned'),
      input: knowledgeUploadSchema,
      access: knowledgeAccessStampSchema
    }),
    z.strictObject({ operation: z.literal('fileAuthorization') }),
    z.strictObject({ operation: z.literal('savePage'), input: knowledgeSavePageSchema }),
    z.strictObject({ operation: z.literal('remember'), input: knowledgeRememberSchema }),
    z.strictObject({ operation: z.literal('mutate'), input: knowledgeMutationSchema }),
    z.strictObject({ operation: z.literal('recover'), input: knowledgeRecoverySchema }),
    z.strictObject({ operation: z.literal('relink'), input: knowledgeRelinkSchema }),
    z.strictObject({
      operation: z.literal('memoryContext'),
      input: knowledgeMemoryContextInputSchema
    }),
    z.strictObject({ operation: z.literal('binding') })
  ])
)
export const knowledgeRemoteOperationSchema = lazyZodSchema(() =>
  z.discriminatedUnion('operation', [
    ...knowledgeRemoteWorkerOperationSchema.options,
    z.strictObject({
      operation: z.literal('sessionContext'),
      input: knowledgeRemoteSessionContextSchema
    }),
    z.strictObject({
      operation: z.literal('turnContext'),
      input: knowledgeRemoteSessionContextSchema
    })
  ])
)
export type KnowledgeRemoteOperation = z.input<typeof knowledgeRemoteOperationSchema>
export const KNOWLEDGE_REMOTE_TRANSFER_BYTES = 16 * 1024 * 1024
export const KNOWLEDGE_REMOTE_CHUNK_BYTES = 128 * 1024
export const knowledgeRemoteChunkSchema = lazyZodSchema(() =>
  z.strictObject({
    offset: z.number().int().min(0).max(KNOWLEDGE_REMOTE_TRANSFER_BYTES),
    total: z.number().int().min(1).max(KNOWLEDGE_REMOTE_TRANSFER_BYTES),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    data: z
      .string()
      .min(1)
      .max(Math.ceil(KNOWLEDGE_REMOTE_CHUNK_BYTES / 3) * 4)
  })
)
export type KnowledgeRemoteChunk = z.infer<typeof knowledgeRemoteChunkSchema>
export const knowledgeRemoteDescriptorSchema = lazyZodSchema(() =>
  z.strictObject({
    callId: z.uuid(),
    memoryFlush: knowledgeMemoryFlushSchema.optional(),
    route: z.enum(['remote-owned', 'federated']).default('remote-owned'),
    runtimeEpoch: z.string().min(1).max(256).optional(),
    origin: knowledgeFederatedOriginSchema.optional(),
    dispatchId: z.string().min(1).max(200),
    rootDispatchId: z.string().min(1).max(200),
    conversationId: z.string().min(1).max(200),
    peerRunId: z.string().min(1).max(200),
    total: z.number().int().min(1).max(KNOWLEDGE_REMOTE_TRANSFER_BYTES),
    sha256: z.string().regex(/^[a-f0-9]{64}$/)
  })
)
export type KnowledgeRemoteDescriptor = z.infer<typeof knowledgeRemoteDescriptorSchema>
export const knowledgeRemoteResponseSchema = lazyZodSchema(() =>
  z.discriminatedUnion('ok', [
    z.strictObject({ ok: z.literal(true), value: z.unknown() }),
    z.strictObject({ ok: z.literal(false), error: z.string().max(4096) })
  ])
)
