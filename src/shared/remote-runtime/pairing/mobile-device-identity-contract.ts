import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// A phone says which model it is and which app build it runs, on each ready control socket. The host
// keeps it on the phone's row for the paired-devices list. A plain claim for display, not proof;
// hosts and apps from before it have none. The row's name stays the one registered with the key.
export const DECLARE_MOBILE_DEVICE_METHOD = 'pairing.declareMobileDevice' as const

const LIMITS = {
  // The hardware model ("iPad Pro").
  modelName: 64,
  // Bundle id or package name of the declaring app.
  appId: 128,
  // The installed app's display name ("Orca").
  appName: 40,
  buildNumber: 32
} as const

const IDENTITY_KEYS = ['modelName', 'appId', 'appName', 'buildNumber'] as const

export const MobileDeviceIdentitySchema = lazyZodSchema(() =>
  z
    .object({
      modelName: z.string().min(1).max(LIMITS.modelName).optional(),
      appId: z.string().min(1).max(LIMITS.appId).optional(),
      appName: z.string().min(1).max(LIMITS.appName).optional(),
      buildNumber: z.string().min(1).max(LIMITS.buildNumber).optional()
    })
    .strict()
)

export type MobileDeviceIdentity = z.infer<typeof MobileDeviceIdentitySchema>

/** Keep only well-formed fields of a stored or received claim; null when nothing usable is left. */
export function parseMobileDeviceIdentity(value: unknown): MobileDeviceIdentity | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const out: MobileDeviceIdentity = {}
  for (const key of IDENTITY_KEYS) {
    const field = (value as Record<string, unknown>)[key]
    if (typeof field === 'string' && field.length > 0 && field.length <= LIMITS[key]) {
      out[key] = field
    }
  }
  return Object.keys(out).length > 0 ? out : null
}

export function sameMobileDeviceIdentity(
  a: MobileDeviceIdentity | null | undefined,
  b: MobileDeviceIdentity | null | undefined
): boolean {
  return IDENTITY_KEYS.every((key) => (a?.[key] ?? null) === (b?.[key] ?? null))
}
