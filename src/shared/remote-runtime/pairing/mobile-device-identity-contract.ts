import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isRecord } from '../../agent-status/child-work/agent-status-child-work-value-guards'

// A phone says which device and which app build it is, on each ready control socket. The host keeps
// it on the phone's row and, while the row still carries the offer's default name, names the row
// after it. A plain claim, not proof; hosts and apps from before it have none.
export const DECLARE_MOBILE_DEVICE_METHOD = 'pairing.declareMobileDevice' as const

// Bundle id or package name of the declaring app.
const MOBILE_APP_ID_MAX_CHARS = 128

export const MobileDeviceIdentitySchema = lazyZodSchema(() =>
  z
    .object({
      // The name the owner gave the phone in its system settings ("Alex's iPhone").
      deviceName: z.string().min(1).max(80).optional(),
      // The hardware model ("iPad Pro").
      modelName: z.string().min(1).max(64).optional(),
      appId: z.string().min(1).max(MOBILE_APP_ID_MAX_CHARS).optional(),
      // The installed app's display name ("Orca").
      appName: z.string().min(1).max(40).optional(),
      buildNumber: z.string().min(1).max(32).optional()
    })
    .strict()
)

export type MobileDeviceIdentity = z.infer<typeof MobileDeviceIdentitySchema>

const IDENTITY_KEYS = ['deviceName', 'modelName', 'appId', 'appName', 'buildNumber'] as const

/** Keep only well-formed fields of a stored or received claim; null when nothing usable is left. */
export function parseMobileDeviceIdentity(value: unknown): MobileDeviceIdentity | null {
  if (!isRecord(value)) {
    return null
  }
  const out: MobileDeviceIdentity = {}
  const limits = {
    deviceName: 80,
    modelName: 64,
    appId: MOBILE_APP_ID_MAX_CHARS,
    appName: 40,
    buildNumber: 32
  }
  for (const key of IDENTITY_KEYS) {
    const field = value[key]
    if (typeof field === 'string' && field.length > 0 && field.length <= limits[key]) {
      out[key] = field
    }
  }
  return Object.keys(out).length > 0 ? out : null
}

function sameMobileDeviceIdentity(
  a: MobileDeviceIdentity | null | undefined,
  b: MobileDeviceIdentity | null | undefined
): boolean {
  return IDENTITY_KEYS.every((key) => (a?.[key] ?? null) === (b?.[key] ?? null))
}

/** "<deviceName> · <appName>", falling back to the model and then to the bundle id; null when unknown. */
export function mobileDeviceLabel(
  identity: MobileDeviceIdentity | null | undefined
): string | null {
  if (!identity) {
    return null
  }
  const device = identity.deviceName ?? identity.modelName
  const app = identity.appName ?? identity.appId
  if (device && app) {
    return `${device} · ${app}`
  }
  return device ?? app ?? null
}

/** The name an offer is minted with before any phone has scanned it ("Mobile 11/29/2026"). */
export function isDefaultMobileDeviceName(name: string): boolean {
  return name === '' || /^Mobile(\s|$)/.test(name)
}

/**
 * What a paired phone's row should change to for a new claim, or null when nothing changes. A row
 * still on the offer's default name or on the previous claim's label takes the new label.
 */
export function mobileIdentityRowPatch(
  row: { name: string; mobileIdentity?: MobileDeviceIdentity },
  identity: MobileDeviceIdentity
): { mobileIdentity: MobileDeviceIdentity; name?: string } | null {
  const label = mobileDeviceLabel(identity)
  const rename =
    label !== null &&
    label !== row.name &&
    (isDefaultMobileDeviceName(row.name) || row.name === mobileDeviceLabel(row.mobileIdentity))
  if (!rename && sameMobileDeviceIdentity(row.mobileIdentity, identity)) {
    return null
  }
  return rename && label ? { mobileIdentity: identity, name: label } : { mobileIdentity: identity }
}
