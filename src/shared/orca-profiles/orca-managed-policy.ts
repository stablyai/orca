export const DEFAULT_MANAGED_OFFLINE_GRACE_HOURS = 72
export const MAX_MANAGED_OFFLINE_GRACE_HOURS = 720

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
  disableRemoteAccess?: boolean
  source: OrcaManagedPolicySource
}

export type OrcaManagedPolicyLoadState =
  | { status: 'none' }
  | { status: 'active'; policy: OrcaManagedPolicy }
  | {
      status: 'invalid'
      source: OrcaManagedPolicySource
      /** English; RPC refusals and logs embed it as is. */
      error: string
      /** Set for policy-value errors, so the UI can translate them; absent for read failures. */
      errorCode?: OrcaManagedPolicyErrorCode
    }

export type OrcaManagedPolicyErrorCode =
  | 'not-object'
  | 'invalid-require-sign-in'
  | 'invalid-allowed-org-ids'
  | 'invalid-sso-domain-hint'
  | 'invalid-offline-grace-hours'
  | 'invalid-disable-telemetry'
  | 'invalid-disable-remote-access'
  | 'allowed-org-ids-without-sign-in'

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
}

const ORG_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
const SSO_DOMAIN_HINT_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/

function readCaseInsensitiveKey(
  entries: readonly [string, unknown][],
  target: string
): { found: boolean; value: unknown } {
  const lower = target.toLowerCase()
  for (const [key, value] of entries) {
    if (key.toLowerCase() === lower) {
      return { found: true, value }
    }
  }
  return { found: false, value: undefined }
}

function parseBooleanValue(value: unknown): boolean | null {
  if (typeof value === 'boolean') {
    return value
  }
  if (value === 1 || value === '1' || value === 'true' || value === 'TRUE') {
    return true
  }
  if (value === 0 || value === '0' || value === 'false' || value === 'FALSE') {
    return false
  }
  return null
}

function parseOrgIdsValue(value: unknown): string[] | null {
  let candidates: unknown[]
  if (Array.isArray(value)) {
    candidates = value
  } else if (typeof value === 'string') {
    candidates = value
      .split(/[\s,;]+/)
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
  } else {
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

function parseOfflineGraceHours(value: unknown): number | null {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim().length > 0
        ? Number(value.trim())
        : Number.NaN
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > MAX_MANAGED_OFFLINE_GRACE_HOURS) {
    return null
  }
  return numeric
}

export function parseRawManagedPolicy(
  raw: unknown,
  source: OrcaManagedPolicySource
): OrcaManagedPolicyLoadState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      status: 'invalid',
      source,
      error: 'Managed policy must be a JSON object or dictionary.',
      errorCode: 'not-object'
    }
  }
  const entries = Object.entries(raw)

  const requireEntry = readCaseInsensitiveKey(entries, 'requireSignIn')
  let requireSignIn: boolean | undefined
  if (requireEntry.found && requireEntry.value !== undefined && requireEntry.value !== null) {
    const parsed = parseBooleanValue(requireEntry.value)
    if (parsed === null) {
      return {
        status: 'invalid',
        source,
        error: 'Invalid requireSignIn value in managed policy.',
        errorCode: 'invalid-require-sign-in'
      }
    }
    requireSignIn = parsed
  }

  const orgsEntry = readCaseInsensitiveKey(entries, 'allowedOrgIds')
  let allowedOrgIds: string[] | undefined
  if (orgsEntry.found && orgsEntry.value !== undefined && orgsEntry.value !== null) {
    const parsed = parseOrgIdsValue(orgsEntry.value)
    if (parsed === null) {
      return {
        status: 'invalid',
        source,
        error: 'Invalid allowedOrgIds value in managed policy.',
        errorCode: 'invalid-allowed-org-ids'
      }
    }
    if (parsed.length > 0) {
      allowedOrgIds = parsed
    }
  }

  const domainEntry = readCaseInsensitiveKey(entries, 'ssoDomainHint')
  let ssoDomainHint: string | undefined
  if (domainEntry.found && domainEntry.value !== undefined && domainEntry.value !== null) {
    if (typeof domainEntry.value !== 'string') {
      return {
        status: 'invalid',
        source,
        error: 'Invalid ssoDomainHint value in managed policy.',
        errorCode: 'invalid-sso-domain-hint'
      }
    }
    const trimmed = domainEntry.value.trim().toLowerCase()
    if (trimmed.length > 0) {
      if (trimmed.length > 253 || !SSO_DOMAIN_HINT_PATTERN.test(trimmed)) {
        return {
          status: 'invalid',
          source,
          error: 'Invalid ssoDomainHint value in managed policy.',
          errorCode: 'invalid-sso-domain-hint'
        }
      }
      ssoDomainHint = trimmed
    }
  }

  const graceEntry = readCaseInsensitiveKey(entries, 'offlineGraceHours')
  let offlineGraceHours = DEFAULT_MANAGED_OFFLINE_GRACE_HOURS
  if (graceEntry.found && graceEntry.value !== undefined && graceEntry.value !== null) {
    const parsed = parseOfflineGraceHours(graceEntry.value)
    if (parsed === null) {
      return {
        status: 'invalid',
        source,
        error: `offlineGraceHours must be an integer between 1 and ${MAX_MANAGED_OFFLINE_GRACE_HOURS}.`,
        errorCode: 'invalid-offline-grace-hours'
      }
    }
    offlineGraceHours = parsed
  }

  const telemetryEntry = readCaseInsensitiveKey(entries, 'disableTelemetry')
  let disableTelemetry: boolean | undefined
  if (telemetryEntry.found && telemetryEntry.value !== undefined && telemetryEntry.value !== null) {
    const parsed = parseBooleanValue(telemetryEntry.value)
    if (parsed === null) {
      return {
        status: 'invalid',
        source,
        error: 'Invalid disableTelemetry value in managed policy.',
        errorCode: 'invalid-disable-telemetry'
      }
    }
    if (parsed) {
      disableTelemetry = true
    }
  }

  const remoteAccessEntry = readCaseInsensitiveKey(entries, 'disableRemoteAccess')
  let disableRemoteAccess: boolean | undefined
  if (
    remoteAccessEntry.found &&
    remoteAccessEntry.value !== undefined &&
    remoteAccessEntry.value !== null
  ) {
    const parsed = parseBooleanValue(remoteAccessEntry.value)
    if (parsed === null) {
      return {
        status: 'invalid',
        source,
        error: 'Invalid disableRemoteAccess value in managed policy.',
        errorCode: 'invalid-disable-remote-access'
      }
    }
    if (parsed) {
      disableRemoteAccess = true
    }
  }

  const effectiveRequireSignIn = requireSignIn ?? Boolean(allowedOrgIds?.length)
  if (!effectiveRequireSignIn && allowedOrgIds?.length) {
    return {
      status: 'invalid',
      source,
      error: 'allowedOrgIds cannot be set when requireSignIn is false.',
      errorCode: 'allowed-org-ids-without-sign-in'
    }
  }
  if (!effectiveRequireSignIn && !disableTelemetry && !disableRemoteAccess) {
    return { status: 'none' }
  }

  return {
    status: 'active',
    policy: {
      requireSignIn: effectiveRequireSignIn,
      ...(allowedOrgIds ? { allowedOrgIds } : {}),
      ...(ssoDomainHint ? { ssoDomainHint } : {}),
      offlineGraceHours,
      ...(disableTelemetry ? { disableTelemetry: true } : {}),
      ...(disableRemoteAccess ? { disableRemoteAccess: true } : {}),
      source
    }
  }
}

/** A policy that can't be read already blocks the app, so it leaves no way in from outside either. */
export function managedPolicyDisablesRemoteAccess(state: OrcaManagedPolicyLoadState): boolean {
  return (
    state.status === 'invalid' ||
    (state.status === 'active' && state.policy.disableRemoteAccess === true)
  )
}
