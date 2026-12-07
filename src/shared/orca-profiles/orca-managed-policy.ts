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

export type OrcaManagedPolicyLoadState =
  | { status: 'none' }
  | { status: 'active'; policy: OrcaManagedPolicy }
  | { status: 'invalid'; source: OrcaManagedPolicySource; error: string }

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
  const fail = (error: string): { ok: false; state: OrcaManagedPolicyLoadState } => ({
    ok: false,
    state: { status: 'invalid', source, error }
  })
  const updates: ManagedUpdatePolicy = {}

  const disableEntry = readCaseInsensitiveKey(entries, 'disableUpdates')
  if (disableEntry.found && disableEntry.value !== undefined && disableEntry.value !== null) {
    const parsed = parseBooleanValue(disableEntry.value)
    if (parsed === null) {
      return fail('Invalid disableUpdates value in managed policy.')
    }
    if (parsed) {
      updates.disableUpdates = true
    }
  }

  const channelEntry = readCaseInsensitiveKey(entries, 'updateChannel')
  if (channelEntry.found && channelEntry.value !== undefined && channelEntry.value !== null) {
    const trimmed =
      typeof channelEntry.value === 'string' ? channelEntry.value.trim().toLowerCase() : ''
    if (trimmed !== 'stable' && trimmed !== 'rc') {
      return fail('updateChannel must be "stable" or "rc".')
    }
    updates.updateChannel = trimmed
  }

  const minVersionEntry = readCaseInsensitiveKey(entries, 'minimumVersion')
  if (
    minVersionEntry.found &&
    minVersionEntry.value !== undefined &&
    minVersionEntry.value !== null
  ) {
    const trimmed = typeof minVersionEntry.value === 'string' ? minVersionEntry.value.trim() : ''
    if (trimmed.length === 0 || trimmed.length > 64 || !isValidAppVersion(trimmed)) {
      return fail('Invalid minimumVersion value in managed policy.')
    }
    updates.minimumVersion = trimmed.replace(/^v/i, '')
  }

  const delayEntry = readCaseInsensitiveKey(entries, 'updateDelayDays')
  if (delayEntry.found && delayEntry.value !== undefined && delayEntry.value !== null) {
    const parsed = parseIntegerInRange(delayEntry.value, 0, MAX_MANAGED_UPDATE_DELAY_DAYS)
    if (parsed === null) {
      return fail(
        `updateDelayDays must be an integer between 0 and ${MAX_MANAGED_UPDATE_DELAY_DAYS}.`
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
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      status: 'invalid',
      source,
      error: 'Managed policy must be a JSON object or dictionary.'
    }
  }
  const entries = Object.entries(raw)

  const requireEntry = readCaseInsensitiveKey(entries, 'requireSignIn')
  let requireSignIn: boolean | undefined
  if (requireEntry.found && requireEntry.value !== undefined && requireEntry.value !== null) {
    const parsed = parseBooleanValue(requireEntry.value)
    if (parsed === null) {
      return { status: 'invalid', source, error: 'Invalid requireSignIn value in managed policy.' }
    }
    requireSignIn = parsed
  }

  const orgsEntry = readCaseInsensitiveKey(entries, 'allowedOrgIds')
  let allowedOrgIds: string[] | undefined
  if (orgsEntry.found && orgsEntry.value !== undefined && orgsEntry.value !== null) {
    const parsed = parseOrgIdsValue(orgsEntry.value)
    if (parsed === null) {
      return { status: 'invalid', source, error: 'Invalid allowedOrgIds value in managed policy.' }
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
        error: 'Invalid ssoDomainHint value in managed policy.'
      }
    }
    const trimmed = domainEntry.value.trim().toLowerCase()
    if (trimmed.length > 0) {
      if (trimmed.length > 253 || !SSO_DOMAIN_HINT_PATTERN.test(trimmed)) {
        return {
          status: 'invalid',
          source,
          error: 'Invalid ssoDomainHint value in managed policy.'
        }
      }
      ssoDomainHint = trimmed
    }
  }

  const graceEntry = readCaseInsensitiveKey(entries, 'offlineGraceHours')
  let offlineGraceHours = DEFAULT_MANAGED_OFFLINE_GRACE_HOURS
  if (graceEntry.found && graceEntry.value !== undefined && graceEntry.value !== null) {
    const parsed = parseIntegerInRange(graceEntry.value, 1, MAX_MANAGED_OFFLINE_GRACE_HOURS)
    if (parsed === null) {
      return {
        status: 'invalid',
        source,
        error: `offlineGraceHours must be an integer between 1 and ${MAX_MANAGED_OFFLINE_GRACE_HOURS}.`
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
        error: 'Invalid disableTelemetry value in managed policy.'
      }
    }
    if (parsed) {
      disableTelemetry = true
    }
  }

  const parsedUpdates = parseManagedUpdatePolicy(entries, source)
  if (!parsedUpdates.ok) {
    return parsedUpdates.state
  }

  const effectiveRequireSignIn = requireSignIn ?? Boolean(allowedOrgIds?.length)
  if (!effectiveRequireSignIn && allowedOrgIds?.length) {
    return {
      status: 'invalid',
      source,
      error: 'allowedOrgIds cannot be set when requireSignIn is false.'
    }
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
      offlineGraceHours,
      ...(disableTelemetry ? { disableTelemetry: true } : {}),
      ...(parsedUpdates.updates ? { updates: parsedUpdates.updates } : {}),
      source
    }
  }
}
