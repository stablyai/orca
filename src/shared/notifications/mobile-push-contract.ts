// Keep strings aligned across desktop, gateway and phone: cloud/packages/push-contract/src.

export const MOBILE_PUSH_SOURCES = ['agent-task-complete', 'terminal-bell', 'plugin'] as const
export type MobilePushSource = (typeof MOBILE_PUSH_SOURCES)[number]

// Host maps richer agent status onto these phone states before gateway submission.
export const MOBILE_PUSH_AGENT_STATES = ['needs-input', 'finished'] as const
export type MobilePushAgentState = (typeof MOBILE_PUSH_AGENT_STATES)[number]

/** iOS notification category. The gateway copies it to `aps.category` only after it advertises support. */
export const MOBILE_PUSH_PROMPT_CATEGORY = 'orca.prompt' as const

export const MOBILE_PUSH_PROMPT_ROLES = ['approve', 'approve-always', 'deny', 'other'] as const
export type MobilePushPromptRole = (typeof MOBILE_PUSH_PROMPT_ROLES)[number]

export type MobilePushPromptOption = {
  optionId: string
  label: string
  role: MobilePushPromptRole
}

/** No `detail`: the watch notification only needs the ids the reply action sends back. */
export type MobilePushPrompt = {
  promptId: string
  options: MobilePushPromptOption[]
}

export const MOBILE_PUSH_PLATFORMS = ['ios', 'android'] as const
export type MobilePushPlatform = (typeof MOBILE_PUSH_PLATFORMS)[number]

export const MOBILE_PUSH_APNS_ENVIRONMENTS = ['sandbox', 'production'] as const
export type MobilePushApnsEnvironment = (typeof MOBILE_PUSH_APNS_ENVIRONMENTS)[number]

export type MobilePushFilter = {
  onlyWhenDesktopAway?: boolean
  onlyWhenAgentNeedsInput?: boolean
  sound?: boolean
  /** The phone app keeps its icon count current, so it can be sent one. */
  badge?: boolean
  /** The iOS app clears its icon badge on open, so live lease renewals need not resend unchanged counts. */
  clearBadgeOnOpen?: boolean
}

export const MOBILE_PUSH_TOKEN_DIGEST_MAX_CHARS = 128

/** Persisted on the paired DeviceEntry so a host restart can push without the phone re-registering. */
export type MobilePushRegistration = {
  registrationId: string
  filter: MobilePushFilter
  expiresAt: number
  /** Same phone token, same digest on every host, so a mirroring host can tell which phones the owning host pushes. */
  tokenDigest?: string
}

export type MobilePushRegisterInput = {
  deviceId: string
  platform: MobilePushPlatform
  token: string
  apnsEnvironment?: MobilePushApnsEnvironment
  filter: MobilePushFilter
}

export type MobilePushRegisterResult =
  | { registered: true; registrationId: string }
  | {
      registered: false
      // Storage failures require registration to be retried; throttling leaves the prior route intact.
      reason:
        | 'gateway_unreachable'
        | 'gateway_rejected'
        | 'not_mobile'
        | 'registration_storage_failed'
        | 'throttled'
    }

function parseFilter(value: unknown): MobilePushFilter | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const filter = value as Partial<MobilePushFilter>
  if (
    (filter.onlyWhenDesktopAway !== undefined && typeof filter.onlyWhenDesktopAway !== 'boolean') ||
    (filter.onlyWhenAgentNeedsInput !== undefined &&
      typeof filter.onlyWhenAgentNeedsInput !== 'boolean') ||
    (filter.sound !== undefined && typeof filter.sound !== 'boolean') ||
    (filter.badge !== undefined && typeof filter.badge !== 'boolean') ||
    (filter.clearBadgeOnOpen !== undefined && typeof filter.clearBadgeOnOpen !== 'boolean')
  ) {
    return null
  }
  return {
    ...(typeof filter.onlyWhenDesktopAway === 'boolean'
      ? { onlyWhenDesktopAway: filter.onlyWhenDesktopAway }
      : {}),
    ...(typeof filter.onlyWhenAgentNeedsInput === 'boolean'
      ? { onlyWhenAgentNeedsInput: filter.onlyWhenAgentNeedsInput }
      : {}),
    ...(typeof filter.sound === 'boolean' ? { sound: filter.sound } : {}),
    ...(typeof filter.badge === 'boolean' ? { badge: filter.badge } : {}),
    ...(typeof filter.clearBadgeOnOpen === 'boolean'
      ? { clearBadgeOnOpen: filter.clearBadgeOnOpen }
      : {})
  }
}

/** Invalid persisted registration means no push for this device, without failing the registry load. */
export function parseMobilePushRegistration(value: unknown): MobilePushRegistration | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const registration = value as Partial<MobilePushRegistration>
  const filter = parseFilter(registration.filter)
  if (
    typeof registration.registrationId !== 'string' ||
    registration.registrationId.length === 0 ||
    !filter ||
    typeof registration.expiresAt !== 'number' ||
    !Number.isFinite(registration.expiresAt)
  ) {
    return undefined
  }
  return {
    registrationId: registration.registrationId,
    filter,
    expiresAt: registration.expiresAt,
    ...(typeof registration.tokenDigest === 'string' &&
    registration.tokenDigest.length > 0 &&
    registration.tokenDigest.length <= MOBILE_PUSH_TOKEN_DIGEST_MAX_CHARS
      ? { tokenDigest: registration.tokenDigest }
      : {})
  }
}

export type MobilePushTestResult =
  | { accepted: true }
  | {
      accepted: false
      reason: 'not_registered' | 'unavailable' | 'rate_limited' | 'rejected'
      /** Push sign-in was refused because this host's clock is this far ahead (negative: behind). Older phones ignore it. */
      clockSkewSeconds?: number
    }
