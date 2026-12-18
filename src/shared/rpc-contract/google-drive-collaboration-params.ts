import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { GoogleCallParams, GoogleRef } from './google-call-params'

export const DriveReplyParams = lazyZodSchema(() =>
  z.object({
    ...GoogleCallParams,
    ref: GoogleRef,
    commentId: z.string().trim().min(1).max(2_048),
    // Leave room for the attribution line added for a bot writing for someone else.
    text: z.string().trim().min(1).max(1_900)
  })
)

export const DriveResolveParams = lazyZodSchema(() =>
  z.object({
    ...GoogleCallParams,
    ref: GoogleRef,
    commentId: z.string().trim().min(1).max(2_048)
  })
)

export const DriveRevisionsParams = lazyZodSchema(() =>
  z.object({
    ...GoogleCallParams,
    ref: GoogleRef,
    pageToken: z.string().min(1).max(2_048).optional(),
    limit: z.number().int().min(1).max(100).optional()
  })
)
