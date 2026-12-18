import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
export const AndroidReverseParams = lazyZodSchema(() => {
  const port = z.number().int().min(1).max(65535)
  const device = z.string().min(1).max(256)
  return z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('list'), device }),
    z.strictObject({ action: z.literal('remove'), device, devicePort: port }),
    z.strictObject({ action: z.literal('add'), device, devicePort: port, hostPort: port })
  ])
})
export type AndroidReverseParams = z.infer<typeof AndroidReverseParams>
