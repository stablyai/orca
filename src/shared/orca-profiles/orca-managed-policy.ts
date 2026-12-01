import type { OrcaCloudCapabilities } from './orca-cloud-capabilities'
import type {
  OrcaCloudOrgSummary,
  OrcaProfileAuthState,
  OrcaProfileAuthStatus,
  OrcaProfileCloudSummary
} from './orca-profiles'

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
  source: OrcaManagedPolicySource
}

export type OrcaManagedPolicyLoadState =
  | { status: 'none' }
  | { status: 'active'; policy: OrcaManagedPolicy }
  | { status: 'invalid'; source: OrcaManagedPolicySource; error: string }

export type OrcaManagedAuthGateReason =
  | 'sign-in-required'
  | 'org-mismatch'
  | 'offline-grace-expired'
  | 'policy-invalid'

export type OrcaManagedAuthGateState = {
  managed: true
  blocked: boolean
  reason?: OrcaManagedAuthGateReason
  allowedOrgIds?: string[]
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
    const parsed = parseOfflineGraceHours(graceEntry.value)
    if (parsed === null) {
      return {
        status: 'invalid',
        source,
        error: `offlineGraceHours must be an integer between 1 and ${MAX_MANAGED_OFFLINE_GRACE_HOURS}.`
      }
    }
    offlineGraceHours = parsed
  }

  const effectiveRequireSignIn = requireSignIn ?? Boolean(allowedOrgIds?.length)
  if (!effectiveRequireSignIn && allowedOrgIds?.length) {
    return {
      status: 'invalid',
      source,
      error: 'allowedOrgIds cannot be set when requireSignIn is false.'
    }
  }
  if (!effectiveRequireSignIn) {
    return { status: 'none' }
  }

  return {
    status: 'active',
    policy: {
      requireSignIn: true,
      ...(allowedOrgIds ? { allowedOrgIds } : {}),
      ...(ssoDomainHint ? { ssoDomainHint } : {}),
      offlineGraceHours,
      source
    }
  }
}

export function sessionMatchesAllowedOrgs(
  organizations: readonly OrcaCloudOrgSummary[] | undefined,
  activeOrgId: string | undefined,
  allowedOrgIds: readonly string[] | undefined
): boolean {
  if (!allowedOrgIds || allowedOrgIds.length === 0) {
    return true
  }
  const allowed = new Set(allowedOrgIds)
  if (activeOrgId && allowed.has(activeOrgId)) {
    return true
  }
  return Boolean(organizations?.some((org) => allowed.has(org.orgId)))
}

export function findPreferredAllowedOrgId(
  organizations: readonly OrcaCloudOrgSummary[] | undefined,
  activeOrgId: string | undefined,
  allowedOrgIds: readonly string[] | undefined
): string | undefined {
  if (!allowedOrgIds || allowedOrgIds.length === 0) {
    return activeOrgId
  }
  const allowed = new Set(allowedOrgIds)
  if (activeOrgId && allowed.has(activeOrgId)) {
    return activeOrgId
  }
  return organizations?.find((org) => allowed.has(org.orgId))?.orgId
}

export function evaluateManagedAuthGate(
  loadState: OrcaManagedPolicyLoadState,
  auth: {
    state: OrcaProfileAuthState
    cloud?: OrcaProfileCloudSummary
    organizations?: OrcaCloudOrgSummary[]
    capabilities?: OrcaCloudCapabilities
  },
  now = Date.now()
): OrcaManagedAuthGateState | undefined {
  if (loadState.status === 'none') {
    return undefined
  }
  if (loadState.status === 'invalid') {
    return {
      managed: true,
      blocked: true,
      reason: 'policy-invalid',
      offlineGraceHours: DEFAULT_MANAGED_OFFLINE_GRACE_HOURS,
      source: loadState.source,
      error: loadState.error
    }
  }
  const { policy } = loadState
  const base = {
    managed: true as const,
    ...(policy.allowedOrgIds ? { allowedOrgIds: policy.allowedOrgIds } : {}),
    ...(policy.ssoDomainHint ? { ssoDomainHint: policy.ssoDomainHint } : {}),
    offlineGraceHours: policy.offlineGraceHours,
    source: policy.source
  }
  if (auth.state !== 'connected' || !auth.cloud) {
    return { ...base, blocked: true, reason: 'sign-in-required' }
  }
  if (
    !sessionMatchesAllowedOrgs(auth.organizations, auth.cloud.activeOrgId, policy.allowedOrgIds)
  ) {
    return { ...base, blocked: true, reason: 'org-mismatch' }
  }
  const refreshedAt = auth.capabilities?.refreshedAt
  const graceMs = policy.offlineGraceHours * 60 * 60 * 1000
  if (
    typeof refreshedAt === 'number' &&
    Number.isFinite(refreshedAt) &&
    now - refreshedAt > graceMs
  ) {
    return { ...base, blocked: true, reason: 'offline-grace-expired' }
  }
  return { ...base, blocked: false }
}

export function isManagedAuthBlocked(auth: OrcaProfileAuthStatus | null | undefined): boolean {
  return auth?.managedGate?.blocked === true
}
