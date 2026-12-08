import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const ColabSettingsParams = lazyZodSchema(() =>
  z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('accounts') }),
    z.strictObject({
      action: z.literal('add'),
      label: z.string().trim().min(1).max(80),
      file: z.string().min(1).max(8192)
    }),
    z.strictObject({ action: z.literal('forget'), id: z.string().regex(/^[a-f0-9]{64}$/) }),
    z.strictObject({ action: z.literal('usage'), id: z.string().regex(/^[a-f0-9]{64}$/) }),
    z.strictObject({ action: z.literal('runs') }),
    z.strictObject({ action: z.literal('status'), id: z.uuid() }),
    z.strictObject({ action: z.literal('result'), id: z.uuid(), file: z.string().min(1).max(4096) })
  ])
)
