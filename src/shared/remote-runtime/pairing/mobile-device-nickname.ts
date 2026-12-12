import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const MobileDeviceNicknameParamsSchema = lazyZodSchema(() =>
  z
    .object({ deviceId: z.string().min(1).max(128), nickname: z.string().max(256).nullable() })
    .strict()
)

export type MobileDeviceNicknameParams = z.infer<typeof MobileDeviceNicknameParamsSchema>
