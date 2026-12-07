import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { z } from 'zod'

export const KNOWLEDGE_UPLOAD_CHUNK_BYTES = 48 * 1024
export const knowledgeUploadSchema = lazyZodSchema(() =>
  z.strictObject({
    requestId: z.uuid(),
    expectedVaultId: z.uuid(),
    filename: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine(
        (value) =>
          !value.includes('\\') &&
          !value.includes('/') &&
          ![...value].some((char) => char.charCodeAt(0) < 32),
        'Attachment filename must not be a path'
      ),
    mediaType: z.string().trim().min(1).max(200).optional(),
    attribution: z.string().trim().min(1).max(1000),
    expectedSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    sourceIdentity: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    bytesBase64: z.string().max(Math.ceil(KNOWLEDGE_UPLOAD_CHUNK_BYTES / 3) * 4),
    final: z.boolean()
  })
)
export type KnowledgeUpload = z.infer<typeof knowledgeUploadSchema>
export const knowledgeBlobReferenceSchema = lazyZodSchema(() =>
  z.strictObject({
    uploadId: z.uuid(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    size: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
  })
)
export type KnowledgeBlobReference = z.infer<typeof knowledgeBlobReferenceSchema>

export const knowledgeAttachFileSchema = lazyZodSchema(() =>
  z.strictObject({
    requestId: z.uuid(),
    expectedVaultId: z.uuid(),
    path: z.string().min(1).max(4096),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    mediaType: z.string().trim().min(1).max(200).optional(),
    attribution: z.string().trim().min(1).max(1000)
  })
)
export type KnowledgeAttachFile = z.infer<typeof knowledgeAttachFileSchema>
