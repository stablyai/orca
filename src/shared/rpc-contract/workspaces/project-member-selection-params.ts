import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const selectedGitMemberIdsSchema = lazyZodSchema(() =>
  z.array(z.string().min(1).max(256)).min(1).max(128)
)

/** Base refs keyed by `ProjectMember.id`. */
export const memberBaseBranchesSchema = lazyZodSchema(() =>
  z
    .record(
      z.string().trim().min(1).max(256),
      z
        .string()
        .trim()
        .min(1)
        .max(256)
        .refine((value) => !value.startsWith('-') && !value.includes('\0'), 'Invalid git ref')
    )
    .refine((record) => Object.keys(record).length <= 128, 'Too many member base branches')
)
