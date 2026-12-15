import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { GoogleCallParams as Call, GoogleRef as Ref } from './google-call-params'

export const DrivePermissionsParams = lazyZodSchema(() =>
  z.object({
    ...Call,
    ref: Ref,
    pageToken: z.string().min(1).max(2_048).optional(),
    limit: z.number().int().min(1).max(50).optional()
  })
)

export const DriveRevokeParams = lazyZodSchema(() =>
  z.object({ ...Call, ref: Ref, permission: z.string().trim().min(1).max(256) })
)

export const DrivePermissionRoleParams = lazyZodSchema(() =>
  z.object({
    ...Call,
    ref: Ref,
    permission: z.string().trim().min(1).max(256),
    role: z.enum(['reader', 'commenter', 'writer'])
  })
)
