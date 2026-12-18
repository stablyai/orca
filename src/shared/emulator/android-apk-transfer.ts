import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const APK_CHUNK_BYTES = 192 * 1024
export const MAX_APK_BYTES = 512 * 1024 * 1024

export const AndroidApkPart = lazyZodSchema(() =>
  z.discriminatedUnion('action', [
    z.object({ action: z.literal('start'), size: z.number().int().positive().max(MAX_APK_BYTES) }),
    z.object({
      action: z.literal('write'),
      offset: z.number().int().nonnegative(),
      data: z
        .string()
        .min(4)
        .max((APK_CHUNK_BYTES * 4) / 3)
        .base64()
    }),
    z.object({ action: z.literal('install') }),
    z.object({ action: z.literal('cancel') })
  ])
)

export type AndroidApkPart = z.infer<typeof AndroidApkPart>
