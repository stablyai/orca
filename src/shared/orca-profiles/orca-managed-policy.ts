import { isValidAppVersion } from '../app-lifecycle/identity/app-version'

export const DEFAULT_MANAGED_OFFLINE_GRACE_HOURS = 72
export const MAX_MANAGED_OFFLINE_GRACE_HOURS = 720
export const MAX_MANAGED_UPDATE_DELAY_DAYS = 90

export type ManagedUpdateChannel = 'stable' | 'rc'

export type ManagedUpdatePolicy = {
  disableUpdates?: boolean
  updateChannel?: ManagedUpdateChannel
  minimumVersion?: string
  updateDelayDays?: number
}

export type OrcaManagedPolicySource =
  | 'macos-mdm'
  | 'windows-registry'
  | 'linux-etc'
  | 'dev-override'

export type OrcaManagedPolicy = {
  requireSignIn: boolean
  allowedOrgIds?: string[]
  ssoDomainHint?: string
  offlineGraceHours: number
  disableTelemetry?: boolean
  updates?: ManagedUpdatePolicy
  source: OrcaManagedPolicySource
}

export type OrcaManagedPolicyErrorCode =
  | 'not-object'
  | 'invalid-require-sign-in'
  | 'invalid-allowed-org-ids'
  | 'invalid-sso-domain-hint'
  | 'invalid-offline-grace-hours'
  | 'invalid-disable-telemetry'
  | 'allowed-org-ids-without-sign-in'
  | 'invalid-disable-updates'
  | 'invalid-update-channel'
  | 'invalid-minimum-version'
  | 'invalid-update-delay-days'

export type OrcaManagedPolicyErrorParams = { max?: number }

export type OrcaManagedPolicyLoadState =
  | { status: 'none' }
  | { status: 'active'; policy: OrcaManagedPolicy }
  | {
      status: 'invalid'
      source: OrcaManagedPolicySource
      error: string
      errorCode?: OrcaManagedPolicyErrorCode
      errorParams?: OrcaManagedPolicyErrorParams
    }

export type OrcaManagedAuthGateReason =
  | 'sign-in-required'
  | 'org-switch-required'
  | 'org-mismatch'
  | 'offline-grace-expired'
  | 'policy-invalid'

export type OrcaManagedAuthGateState = {
  managed: true
  blocked: boolean
  reason?: OrcaManagedAuthGateReason
  allowedOrgIds?: string[]
  suggestedOrgId?: string
  ssoDomainHint?: string
  offlineGraceHours: number
  source: OrcaManagedPolicySource
  error?: string
  errorCode?: OrcaManagedPolicyErrorCode
  errorParams?: OrcaManagedPolicyErrorParams
}

const ORG_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
const SSO_DOMAIN_HINT_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/

function readCaseInsensitiveValue(entries: readonly [string, unknown][], target: string): unknown {
  const lower = target.toLowerCase()
  return entries.find(([key]) => key.toLowerCase() === lower)?.[1]
}

function readPresentValue(entries: readonly [string, unknown][], target: string): unknown {
  const value = readCaseInsensitiveValue(entries, target)
  return value === null ? undefined : value
}

function parseBooleanValue(value: unknown): boolean | null {
  if (typeof value === 'boolean') {
    return value
  }
  if (value === 1 || value === '1' || value === 'true' || value === 'TRUE') {
    return true
  }
  return value === 0 || value === '0' || value === 'false' || value === 'FALSE' ? false : null
}

function parseOrgIdsValue(value: unknown): string[] | null {
  const candidates = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value
          .split(/[\s,;]+/)
          .map((entry) => entry.trim())
          .filter(Boolean)
      : null
  if (!candidates) {
    return null
  }
  const parsed: string[] = []
  for (const entry of candidates) {
    if (typeof entry !== 'string') {
      return null
    }
    const trimmed = entry.trim()
    if (!ORG_ID_PATTERN.test(trimmed)) {
      return null
    }
    if (!parsed.includes(trimmed)) {
      parsed.push(trimmed)
    }
  }
  return parsed
}

function parseIntegerInRange(value: unknown, min: number, max: number): number | null {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim().length > 0
        ? Number(value.trim())
        : Number.NaN
  return Number.isInteger(numeric) && numeric >= min && numeric <= max ? numeric : null
}

function parseManagedUpdatePolicy(
  entries: readonly [string, unknown][],
  source: OrcaManagedPolicySource
): { ok: true; updates?: ManagedUpdatePolicy } | { ok: false; state: OrcaManagedPolicyLoadState } {
  const fail = (
    error: string,
    errorCode: OrcaManagedPolicyErrorCode,
    errorParams?: OrcaManagedPolicyErrorParams
  ): { ok: false; state: OrcaManagedPolicyLoadState } => ({
    ok: false,
    state: { status: 'invalid', source, error, errorCode, ...(errorParams ? { errorParams } : {}) }
  })
  const updates: ManagedUpdatePolicy = {}

  const disableValue = readCaseInsensitiveValue(entries, 'disableUpdates')
  if (disableValue !== undefined) {
    const parsed = parseBooleanValue(disableValue)
    if (parsed === null) {
      return fail('Invalid disableUpdates value in managed policy.', 'invalid-disable-updates')
    }
    if (parsed) {
      updates.disableUpdates = true
    }
  }

  const channelValue = readCaseInsensitiveValue(entries, 'updateChannel')
  if (channelValue !== undefined) {
    const trimmed = typeof channelValue === 'string' ? channelValue.trim().toLowerCase() : ''
    if (trimmed !== 'stable' && trimmed !== 'rc') {
      return fail('updateChannel must be "stable" or "rc".', 'invalid-update-channel')
    }
    updates.updateChannel = trimmed
  }

  const minVersionValue = readCaseInsensitiveValue(entries, 'minimumVersion')
  if (minVersionValue !== undefined) {
    const trimmed = typeof minVersionValue === 'string' ? minVersionValue.trim() : ''
    if (trimmed.length === 0 || trimmed.length > 64 || !isValidAppVersion(trimmed)) {
      return fail('Invalid minimumVersion value in managed policy.', 'invalid-minimum-version')
    }
    updates.minimumVersion = trimmed.replace(/^v/i, '')
  }

  const delayValue = readCaseInsensitiveValue(entries, 'updateDelayDays')
  if (delayValue !== undefined) {
    const parsed = parseIntegerInRange(delayValue, 0, MAX_MANAGED_UPDATE_DELAY_DAYS)
    if (parsed === null) {
      return fail(
        `updateDelayDays must be an integer between 0 and ${MAX_MANAGED_UPDATE_DELAY_DAYS}.`,
        'invalid-update-delay-days',
        { max: MAX_MANAGED_UPDATE_DELAY_DAYS }
      )
    }
    updates.updateDelayDays = parsed
  }

  return { ok: true, ...(Object.keys(updates).length > 0 ? { updates } : {}) }
}

export function parseRawManagedPolicy(
  raw: unknown,
  source: OrcaManagedPolicySource
): OrcaManagedPolicyLoadState {
  const fail = (
    error: string,
    errorCode: OrcaManagedPolicyErrorCode,
    errorParams?: OrcaManagedPolicyErrorParams
  ): OrcaManagedPolicyLoadState => ({
    status: 'invalid',
    source,
    error,
    errorCode,
    ...(errorParams ? { errorParams } : {})
  })
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return fail('Managed policy must be a JSON object or dictionary.', 'not-object')
  }
  const entries = Object.entries(raw)

  const rawRequire = readPresentValue(entries, 'requireSignIn')
  const requireSignIn = rawRequire !== undefined ? parseBooleanValue(rawRequire) : undefined
  if (requireSignIn === null) {
    return fail('Invalid requireSignIn value in managed policy.', 'invalid-require-sign-in')
  }

  const rawOrgs = readPresentValue(entries, 'allowedOrgIds')
  const parsedOrgs = rawOrgs !== undefined ? parseOrgIdsValue(rawOrgs) : undefined
  if (parsedOrgs === null) {
    return fail('Invalid allowedOrgIds value in managed policy.', 'invalid-allowed-org-ids')
  }
  const allowedOrgIds = parsedOrgs?.length ? parsedOrgs : undefined

  const rawDomain = readPresentValue(entries, 'ssoDomainHint')
  let ssoDomainHint: string | undefined
  if (rawDomain !== undefined) {
    const trimmed = typeof rawDomain === 'string' ? rawDomain.trim().toLowerCase() : null
    if (
      trimmed === null ||
      (trimmed.length > 0 && (trimmed.length > 253 || !SSO_DOMAIN_HINT_PATTERN.test(trimmed)))
    ) {
      return fail('Invalid ssoDomainHint value in managed policy.', 'invalid-sso-domain-hint')
    }
    ssoDomainHint = trimmed || undefined
  }

  const rawGrace = readPresentValue(entries, 'offlineGraceHours')
  const parsedGrace =
    rawGrace !== undefined
      ? parseIntegerInRange(rawGrace, 1, MAX_MANAGED_OFFLINE_GRACE_HOURS)
      : DEFAULT_MANAGED_OFFLINE_GRACE_HOURS
  if (parsedGrace === null) {
    return fail(
      `offlineGraceHours must be an integer between 1 and ${MAX_MANAGED_OFFLINE_GRACE_HOURS}.`,
      'invalid-offline-grace-hours',
      { max: MAX_MANAGED_OFFLINE_GRACE_HOURS }
    )
  }

  const rawTelemetry = readPresentValue(entries, 'disableTelemetry')
  const parsedTelemetry = rawTelemetry !== undefined ? parseBooleanValue(rawTelemetry) : undefined
  if (parsedTelemetry === null) {
    return fail('Invalid disableTelemetry value in managed policy.', 'invalid-disable-telemetry')
  }
  const disableTelemetry = parsedTelemetry === true ? true : undefined

  const parsedUpdates = parseManagedUpdatePolicy(entries, source)
  if (!parsedUpdates.ok) {
    return parsedUpdates.state
  }

  const effectiveRequireSignIn = requireSignIn ?? Boolean(allowedOrgIds?.length)
  if (!effectiveRequireSignIn && allowedOrgIds?.length) {
    return fail(
      'allowedOrgIds cannot be set when requireSignIn is false.',
      'allowed-org-ids-without-sign-in'
    )
  }
  if (!effectiveRequireSignIn && !disableTelemetry && !parsedUpdates.updates) {
    return { status: 'none' }
  }

  return {
    status: 'active',
    policy: {
      requireSignIn: effectiveRequireSignIn,
      ...(allowedOrgIds ? { allowedOrgIds } : {}),
      ...(ssoDomainHint ? { ssoDomainHint } : {}),
      offlineGraceHours: parsedGrace,
      ...(disableTelemetry ? { disableTelemetry: true } : {}),
      ...(parsedUpdates.updates ? { updates: parsedUpdates.updates } : {}),
      source
    }
  }
}
