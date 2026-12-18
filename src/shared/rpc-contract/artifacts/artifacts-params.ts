import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { ARTIFACT_MAX_CONTENT_BYTES, artifactWriteFits } from '../../artifacts/artifacts'

export const CloudOptions = {
  apiUrl: z.string().max(2_048).optional(),
  authToken: z.string().max(16_384).optional()
}

export const MobileArtifactListParams = lazyZodSchema(() =>
  z.strictObject({ cursor: z.string().min(1).max(2_048).optional() })
)

export const ListOptions = lazyZodSchema(() =>
  z.object({
    ...CloudOptions,
    cursor: z.string().min(1).max(2_048).optional()
  })
)

export const SourceRequest = lazyZodSchema(() =>
  z.object({
    sourceKey: z.string().min(1).max(32_768),
    ...CloudOptions
  })
)

export const WriteRequest = lazyZodSchema(() =>
  z
    .object({
      sourceKey: z.string().min(1).max(32_768),
      content: z.string().min(1).max(ARTIFACT_MAX_CONTENT_BYTES),
      contentType: z.enum(['text/html', 'text/markdown']),
      fileName: z.string().min(1).max(512),
      title: z.string().max(512).optional(),
      discardPendingCreate: z.string().length(64).optional(),
      recoverPendingCreate: z.string().length(64).optional(),
      recoveredSlug: z.string().min(1).max(512).optional(),
      ...CloudOptions
    })
    .refine(artifactWriteFits, {
      message: 'Invalid recovery confirmation or oversized artifact request.'
    })
)

export const ArtifactsDeleteParams = lazyZodSchema(() =>
  z.object({ id: z.string().min(1), ...CloudOptions })
)
